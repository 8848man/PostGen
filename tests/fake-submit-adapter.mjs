export async function submitPlatformReservation(_sessionId, _job, beforeSubmit) {
  await beforeSubmit();
  throw new Error('fake adapter failed after submit');
}
export async function openEditor() { throw new Error('unused'); }
export async function resumeEditorSession() { throw new Error('unused'); }
export async function readEditorSession() { throw new Error('unused'); }
export async function recheckPlatformReservation() { throw new Error('unused'); }
