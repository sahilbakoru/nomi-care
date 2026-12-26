// Scripted patient turns used by the batch runner in simulate mode.
// Each scripted utterance is fed to the real orchestrator (LLM + tools), so the
// whole extraction / red-flag / escalation pipeline runs exactly as it would on
// a live call.

export function getScriptedPatientTurns(call, patientName = '') {
  const name = String(patientName || '').toLowerCase();

  if (name.includes('rakesh')) {
    return ['Haan bolo, thoda thoda fever tha raat ko', 'Pain toh normal hai, swelling nahi hai'];
  }
  if (name.includes('meera')) {
    return ['No fever at all', 'Just mild soreness, no swelling'];
  }
  if (name.includes('anita')) {
    return ['Haan maine chai aur biscuit khaya tha 4 baje'];
  }
  if (name.includes('sharma')) {
    return ['Haan dawai le li', 'Halka chakkar aa raha hai'];
  }

  // Generic script for any other patient, based on the scenario.
  switch (call?.scenarioKey) {
    case 'post_surgery':
      return ['No fever', 'Mild pain, no swelling'];
    case 'clinic_prep':
      return ['Only water since morning'];
    case 'caregiver_checkin':
      return ['Haan dawai le li', 'Theek hoon, steady hoon'];
    default:
      return ['Theek hai, thank you.'];
  }
}

export const GENERIC_CLOSING_TURN = 'Theek hai, thank you.';
