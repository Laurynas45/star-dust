import { NextRequest, NextResponse } from "next/server";
import { enqueueJob } from "@/lib/providers";
import { guardComfyWorkflows } from "@/lib/providers/comfyui";
import { comfyGateBeforeRenderShot, renderShot } from "@/lib/render";
import { getShot } from "@/lib/storage";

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
  const acknowledgeModel =
    typeof body.acknowledgeModel === "string" ? body.acknowledgeModel : undefined;
  const force = body.force === true;
  const confirmApproved = body.confirmApproved === true;
  const gate = comfyGateBeforeRenderShot(shot.id, { force, confirmApproved });
  const block = await guardComfyWorkflows(gate.workflows, gate.loras, gate.spark, gate.forecast);
  if (block) return NextResponse.json({ ok: false, ...block }, { status: block.status });
  const result = renderShot(shot.id, { acknowledgeModel, force, confirmApproved });
  if (!result.ok) return NextResponse.json(result, { status: result.status });
  for (const job of result.jobs) enqueueJob(job.id);
  return NextResponse.json(
    { jobs: result.jobs, skipped: result.skipped },
    { status: result.jobs.length > 0 ? 201 : 200 }
  );
}
