'use server'

import { revalidatePath } from 'next/cache';
import type { Prisma } from '@prisma/client';
import { PaymentCaptureSource, PaymentChannel, PaymentStatus, Role } from '@prisma/client';
import { Permission } from '@/lib/permissions';
import { getActiveYear } from '@/lib/edition';
import { prisma } from '@/lib/prisma';
import { executeSafeAction } from '@/lib/safe-action';
import { verifyUserPayment } from '@/server/actions/admin';

type OnSpotListFilters = {
	search?: string;
	status?: PaymentStatus | 'ALL';
	paymentChannel?: PaymentChannel | 'ALL';
	page?: number;
	pageSize?: number;
};

export async function approveOnSpotPayment(input: { userId: string; deviceId?: string; note?: string }) {
	const result = await verifyUserPayment(input.userId, 'APPROVE', {
		expectedCaptureSource: PaymentCaptureSource.ON_SPOT,
		deviceId: input.deviceId?.slice(0, 120),
		note: input.note?.slice(0, 500),
	});
	if (result.success) {
		revalidatePath('/admin/onspot-registration');
	}
	return result;
}

export async function rejectOnSpotPayment(input: { userId: string; reason?: string; note?: string }) {
	const result = await verifyUserPayment(input.userId, 'REJECT', {
		expectedCaptureSource: PaymentCaptureSource.ON_SPOT,
		reason: input.reason?.slice(0, 300),
		note: input.note?.slice(0, 500),
	});
	if (result.success) {
		revalidatePath('/admin/onspot-registration');
	}
	return result;
}

export async function getOnSpotParticipants(filters: OnSpotListFilters = {}) {
	return executeSafeAction({ roles: [Role.ADMIN] }, async (session) => {
		const search = (filters.search || '').trim();
		const status = filters.status || 'ALL';
		const paymentChannel = filters.paymentChannel || 'ALL';
		const page = Math.max(1, Math.trunc(filters.page || 1));
		const pageSize = Math.min(Math.max(1, Math.trunc(filters.pageSize || 25)), 100);
		const activeYear = getActiveYear();

		const where = {
			onSpotProfile: { isNot: null },
			...(search
				? {
						OR: [
							{ firstName: { contains: search, mode: 'insensitive' as const } },
							{ lastName: { contains: search, mode: 'insensitive' as const } },
							{ email: { contains: search, mode: 'insensitive' as const } },
							{ phone: { contains: search, mode: 'insensitive' as const } },
							{ shacklesId: { contains: search, mode: 'insensitive' as const } },
						],
					}
				: {}),
			payment: {
				...(status !== 'ALL' ? { status } : {}),
				...(paymentChannel !== 'ALL' ? { paymentChannel } : {}),
				captureSource: PaymentCaptureSource.ON_SPOT,
				year: activeYear,
			},
		};

		const [users, total] = await Promise.all([
			prisma.user.findMany({
				where,
				include: {
					payment: true,
					onSpotProfile: true,
					registrations: {
						include: {
							event: {
								select: { name: true },
							},
						},
						orderBy: { createdAt: 'desc' },
						take: 5,
					},
				},
				orderBy: { createdAt: 'desc' },
				skip: (page - 1) * pageSize,
				take: pageSize,
			}),
			prisma.user.count({ where }),
		]);

		return { data: users, total };
	});
}

export async function getOnSpotSummary() {
	return executeSafeAction({ roles: [Role.ADMIN] }, async () => {
		const activeYear = getActiveYear();
		const baseWhere = { captureSource: PaymentCaptureSource.ON_SPOT, year: activeYear };
		const [total, pending, verified, rejected, cash, online] = await Promise.all([
			prisma.payment.count({ where: baseWhere }),
			prisma.payment.count({ where: { ...baseWhere, status: PaymentStatus.PENDING } }),
			prisma.payment.count({ where: { ...baseWhere, status: PaymentStatus.VERIFIED } }),
			prisma.payment.count({ where: { ...baseWhere, status: PaymentStatus.REJECTED } }),
			prisma.payment.count({ where: { ...baseWhere, paymentChannel: PaymentChannel.CASH } }),
			prisma.payment.count({ where: { ...baseWhere, paymentChannel: PaymentChannel.ONLINE } }),
		]);

		return { total, pending, verified, rejected, cash, online };
	});
}