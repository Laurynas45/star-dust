import { NextRequest, NextResponse } from "next/server";
import { parseLoraList } from "@/lib/loras";
import { readSamplerFields } from "@/lib/sampler";
import { readSparseField } from "@/lib/sparse-attention";
import { readStepCacheField } from "@/lib/step-cache";
import { readNegativePromptField } from "@/lib/negative-prompt";
import { createProject, listProjects } from "@/lib/storage";
import { LoraRef } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(listProjects());
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const name = typeof body.name === "string" ? body.name : "Untitled Project";
  const description = typeof body.description === "string" ? body.description : "";
  let loras: LoraRef[] | undefined;
  if ("loras" in body && body.loras !== undefined) {
    const parsed = parseLoraList(body.loras, "loras");
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    loras = parsed.loras;
  }
  const sampler = readSamplerFields(body as Record<string, unknown>);
  if (!sampler.ok) return NextResponse.json({ error: sampler.error }, { status: 400 });
  const sparse = readSparseField(body as Record<string, unknown>);
  if (!sparse.ok) return NextResponse.json({ error: sparse.error }, { status: 400 });
  const stepCache = readStepCacheField(body as Record<string, unknown>);
  if (!stepCache.ok) return NextResponse.json({ error: stepCache.error }, { status: 400 });
  const negative = readNegativePromptField(body as Record<string, unknown>);
  if (!negative.ok) return NextResponse.json({ error: negative.error }, { status: 400 });
  const project = createProject(
    name,
    description,
    loras,
    sampler,
    sparse.sparseAttention ?? null,
    stepCache.stepCache ?? null,
    negative.negativePrompt ?? null
  );
  return NextResponse.json(project, { status: 201 });
}
