import { z } from 'zod';
import { getSession } from '@/lib/session';
import { NextResponse } from 'next/server';
import { processChatStream } from '@/server/services/ai.service';

const chatRequestSchema = z.object({
    messages: z.array(
        z.object({
            role: z.enum(['user', 'assistant']),
            content: z.string().min(1).max(5000),
        })
    ).min(1, "At least one message is required"),
});

export async function POST(req: Request) {
    try {
        const body = await req.json().catch(() => ({}));
        const validationResult = chatRequestSchema.safeParse(body);

        if (!validationResult.success) {
            return NextResponse.json(
                {
                    error: "Invalid request format",
                    details: validationResult.error.flatten().fieldErrors,
                },
                { status: 400 }
            );
        }

        const { messages } = validationResult.data;
        const session = await getSession();
        const userId = session?.userId ? String(session.userId) : "anonymous";

        return await processChatStream({ messages, userId });
    } catch (error: unknown) {
        console.error('[Chat] Endpoint error:', error);
        return NextResponse.json(
            { error: 'An unexpected error occurred. Please try again.' },
            { status: 500 }
        );
    }
}