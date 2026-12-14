import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <div className="card max-w-md p-8 text-center">
        <h1 className="text-lg font-semibold">Not found</h1>
        <p className="mt-2 text-sm text-slate-600">That page or record does not exist, or belongs to another company.</p>
        <Link href="/" className="btn-secondary mt-6">Home</Link>
      </div>
    </div>
  );
}
