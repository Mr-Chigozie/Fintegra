import Link from "next/link";

export function AuthFrame({ title, children, wide }: { title: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className={`card w-full ${wide ? "max-w-3xl" : "max-w-md"} p-8`}>
        <Link href="/" className="text-sm text-slate-500 hover:underline">← Home</Link>
        <h1 className="mb-6 mt-2 text-xl font-semibold">{title}</h1>
        {children}
      </div>
    </div>
  );
}
