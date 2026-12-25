import Link from 'next/link';
import OnSpotRegistrationForm from '@/components/features/OnSpotRegistrationForm';
import { getActiveYearShort } from '@/lib/edition';
import { isOnSpotRegistrationOpen } from '@/lib/registration-window';

export const dynamic = 'force-dynamic';

export default function OnSpotRegistrationPage() {
  const activeYearShort = getActiveYearShort();
  const isOpen = isOnSpotRegistrationOpen();

  if (!isOpen) {
    return (
      <div className="min-h-screen bg-gray-50 py-16">
        <div className="mx-auto w-full max-w-xl px-4 text-center">
          <h1 className="text-3xl font-bold text-gray-900">Shackles &apos;{activeYearShort} On-Spot Registration</h1>
          <p className="mt-4 text-gray-600">
            On-spot registration is not open yet. Please complete online registration before the deadline.
          </p>
          <Link
            href="/register"
            className="mt-6 inline-block rounded-lg bg-black px-5 py-3 text-sm font-semibold text-white hover:bg-gray-800"
          >
            Go to Online Registration
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 py-10">
      <div className="mx-auto w-full max-w-3xl px-4">
        <div className="mb-8 text-center">
          <h1 className="text-3xl font-bold text-gray-900">Shackles &apos;{activeYearShort} On-Spot Registration</h1>
          <p className="mt-2 text-gray-600">
            Submit your details and payment info. Your account is activated after admin verification.
          </p>
        </div>

        <OnSpotRegistrationForm />
      </div>
    </div>
  );
}
