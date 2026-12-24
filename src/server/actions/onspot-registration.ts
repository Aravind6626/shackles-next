'use server'

import { revalidatePath } from 'next/cache';
import type { Prisma } from '@prisma/client';
import { PaymentCaptureSource, PaymentChannel, PaymentStatus, Role } from '@prisma/client';
import { Permission } from '@/lib/permissions';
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
	return executeSafeAction({ roles: [Role.ADMIN] }, async () => {
		const result = await verifyUserPayment(input.userId, 'APPROVE', {
			expectedCaptureSource: PaymentCaptureSource.ON_SPOT,
			deviceId: input.deviceId?.slice(0, 120),
			note: input.note?.slice(0, 500),
		});
		if (!result.success) {
			throw new Error(result.error || 'Unable to approve payment.');
		}

		revalidatePath('/admin/onspot-registration');
		return { success: true };
	});
}

export async function rejectOnSpotPayment(input: { userId: string; reason?: string; note?: string }) {
	return executeSafeAction({ roles: [Role.ADMIN] }, async () => {
		const result = await verifyUserPayment(input.userId, 'REJECT', {
			expectedCaptureSource: PaymentCaptureSource.ON_SPOT,
			reason: input.reason?.slice(0, 300),
			note: input.note?.slice(0, 500),
		});
		if (!result.success) {
			throw new Error(result.error || 'Unable to reject payment.');
		}

		revalidatePath('/admin/onspot-registration');
		return { success: true };
	});
}

export async function getOnSpotParticipants(filters: OnSpotListFilters = {}) {
	return executeSafeAction({ roles: [Role.ADMIN] }, async (session) => {
		const search = (filters.search || '').trim();
		const status = filters.status || 'ALL';
		const paymentChannel = filters.paymentChannel || 'ALL';
		const page = Math.max(1, filters.page || 1);
		const pageSize = filters.pageSize || 25;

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
	return executeSafeAction({ roles: [Role.ADMIN] }, async (session) => {
		const [total, pending, verified, rejected, cash, online] = await Promise.all([
			prisma.payment.count({ where: { captureSource: PaymentCaptureSource.ON_SPOT } }),
			prisma.payment.count({ where: { captureSource: PaymentCaptureSource.ON_SPOT, status: PaymentStatus.PENDING } }),
			prisma.payment.count({ where: { captureSource: PaymentCaptureSource.ON_SPOT, status: PaymentStatus.VERIFIED } }),
			prisma.payment.count({ where: { captureSource: PaymentCaptureSource.ON_SPOT, status: PaymentStatus.REJECTED } }),
			prisma.payment.count({ where: { captureSource: PaymentCaptureSource.ON_SPOT, paymentChannel: PaymentChannel.CASH } }),
			prisma.payment.count({ where: { captureSource: PaymentCaptureSource.ON_SPOT, paymentChannel: PaymentChannel.ONLINE } }),
		]);

		return { total, pending, verified, rejected, cash, online };
	});
}