export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  if (process.env.NODE_ENV !== "development") return new Response(null, { status: 404 });
  const { localFlush } = await import("@/lib/dev-flush/local");
  return localFlush(request);
}
