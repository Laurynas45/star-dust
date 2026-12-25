import { resolveComfyChoice } from "./comfy-choice";
import { measureStill } from "./cost";
import { customGraphPreflightBox } from "./custom-workflow-files";
import { buildPreflight, PreflightReport } from "./preflight";
import { effectiveSampler } from "./sampler";
import { planSampler } from "./sampler-run";
import { effectiveNegativePrompt } from "./negative-prompt";
import { planNegativePrompt } from "./negative-prompt-run";
import { AppSettings, Project, Shot, isCustomGraphId } from "./types";

/**
 * Reads still sizes from disk and builds the advisory preflight report.
 * A chained shot with no extracted frame yet has no size to check.
 * The user's still is left out of that check, because the render does not use it.
 */
export function preflightStoredProject(
  project: Project,
  shots: readonly Shot[],
  settings: AppSettings
): PreflightReport {
  return buildPreflight({
    styleBase: project.styleBase,
    provider: settings.provider,
    outputWidth: project.outputWidth,
    outputHeight: project.outputHeight,
    settings,
    project,
    shots: shots.map((shot) => {
      const size = sizeForPreflight(shot);
      const choice = resolveComfyChoice({ settings, project, shot });
      const samplerNote = planSampler(
        settings.provider,
        choice.workflow,
        effectiveSampler(project, shot)
      ).notes.join(" ");
      const negativeNote = planNegativePrompt(
        settings.provider,
        choice.workflow,
        effectiveNegativePrompt(project, shot)
      ).notes.join(" ");
      return {
        id: shot.id,
        position: shot.position,
        prompt: shot.prompt,
        presetId: shot.presetId,
        chainFromPrevious: shot.chainFromPrevious,
        comfyuiWorkflow: shot.comfyuiWorkflow,
        comfyLowMemory: shot.comfyLowMemory,
        customBox: isCustomGraphId(choice.workflow)
          ? customGraphPreflightBox(choice.workflow, choice.lowMemory)
          : null,
        width: size?.width ?? null,
        height: size?.height ?? null,
        ...(samplerNote ? { samplerNote } : {}),
        ...(negativeNote ? { negativeNote } : {}),
      };
    }),
  });
}

function sizeForPreflight(shot: Shot): { width: number; height: number } | null {
  if (shot.chainFromPrevious && !shot.chainedStartImagePath) return null;
  const measured = measureStill(shot);
  if (measured.width == null || measured.height == null) return null;
  return { width: measured.width, height: measured.height };
}
