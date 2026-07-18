import { readJob } from "@/lib/job-store";
import { isLoopbackRequest, safeError } from "@/lib/security";
import { buildProvenance } from "@/lib/provenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!isLoopbackRequest(request)) {
    return Response.json({ error: "Local request rejected" }, { status: 403 });
  }
  const { id } = await params;
  try {
    const body = JSON.stringify(buildProvenance(await readJob(id)), null, 2);
    return new Response(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="inkbridge-${id}-provenance.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return Response.json({ error: safeError(error) }, { status: 404 });
  }
}
