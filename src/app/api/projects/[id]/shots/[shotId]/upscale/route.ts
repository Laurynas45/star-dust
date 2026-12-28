import { NextRequest, NextResponse } from "next/server";
import { getShot } from "@/lib/storage";
import { queueClipUpscale } from "@/lib/upscale";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string; shotId: string } }
) {
  const shot = getShot(params.shotId);
  if (!shot || shot.projectId !== params.id) {
    return NextResponse.json({ error: "Shot not found" }, { status: 404 });
  }
  const body = await req.json().catch(() => ({}));
  const result = await queueClipUpscale(params.id, params.shotId, {
    model: body.model,
    method: body.method,
    radius: body.radius,
    factor: body.factor,
    deflicker: body.deflicker,
    jobId: body.jobId,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ job: result.job, note: result.note });
}
