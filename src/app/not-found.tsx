import Link from "next/link";

/**
 * Root not-found page — shown when no route matches the requested URL.
 *
 * @see https://nextjs.org/docs/app/api-reference/file-conventions/not-found
 */
export default function NotFound() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-6 px-4 text-center">
      <div className="flex flex-col items-center gap-3">
        <span className="text-6xl font-bold tracking-tight text-gray-200">
          404
        </span>

        <h1 className="text-2xl font-semibold tracking-tight text-gray-900">
          Page not found
        </h1>

        <p className="max-w-md text-sm text-gray-600">
          The page you&apos;re looking for doesn&apos;t exist or has been moved.
          Check the URL or head back to the homepage.
        </p>
      </div>

      <Link
        href="/"
        className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-800"
      >
        Back to home
      </Link>
    </div>
  );
}
