import { generateHostImage } from './host-image.mjs';
import { checkHostImage } from './host-image-check.mjs';
import { importGeneratedImage, discardGeneratedImage } from './images.mjs';
import { redactSensitiveText } from './redact.mjs';

export async function runImageAttempts(input, { remaining, autoCheck }, deps = {}) {
  const generate = deps.generate || generateHostImage;
  const check = deps.check || checkHostImage;
  const importImage = deps.importImage || importGeneratedImage;
  const discard = deps.discard || discardGeneratedImage;
  const attempts = [];
  let feedback = '';
  for (let index = 0; index < remaining; index++) {
    let generated;
    let storedPath;
    try {
      generated = await generate({ ...input, feedback });
    } catch (error) {
      attempts.push({ failure: { stage: 'host', reason: redactSensitiveText(String(error.message).slice(0, 400)) } });
      if (index + 1 < Math.min(remaining, 2)) { feedback = attempts.at(-1).failure.reason; continue; }
      error.attempts = attempts;
      throw error;
    }
    try {
      storedPath = await importImage(generated.path);
    } catch (error) {
      attempts.push({ usage: generated.usage, imageUsage: generated.imageUsage, failure: { stage: 'import', reason: redactSensitiveText(String(error.message).slice(0, 400)) } });
      if (index + 1 < Math.min(remaining, 2)) { feedback = attempts.at(-1).failure.reason; continue; }
      error.attempts = attempts;
      throw error;
    }
    let verdict = null;
    let checkUsage = null;
    if (autoCheck) {
      try {
        const checked = await check({ generatedPath: storedPath, referencePaths: input.referencePaths, scene: input.scene, request: input.request, model: input.model });
        verdict = checked.check;
        checkUsage = checked.usage;
      } catch (error) {
        verdict = { passed: false, reason: `자동 점검 오류: ${redactSensitiveText(String(error.message).slice(0, 400))}` };
      }
    }
    attempts.push({ usage: generated.usage, imageUsage: generated.imageUsage, check: verdict, checkUsage });
    if (!autoCheck || verdict.passed || index === remaining - 1) return { storedPath, attempts };
    feedback = verdict.reason;
    await discard(storedPath);
  }
  throw new Error('No image candidate was generated');
}
