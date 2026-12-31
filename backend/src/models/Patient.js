import mongoose from 'mongoose';

const patientSchema = new mongoose.Schema({
  name: { type: String, required: true },
  phone: { type: String, required: true, index: true },
  language: { type: String, default: 'en-IN' },
  caregiverName: { type: String, default: '' },
  caregiverPhone: { type: String, default: '' },
  consentGiven: { type: Boolean, default: false },
  verified: { type: Boolean, default: false },
  // --- post-call workflow preferences (all optional) ---
  email: { type: String, default: '' },
  assignedNurseEmail: { type: String, default: '' },
  assignedNurseName: { type: String, default: '' },
  onCallDoctorPhone: { type: String, default: '' },
  preferredCallTime: { type: String, default: '' },
  prefersText: { type: Boolean, default: false },
  optOut: { type: Boolean, default: false },
  // --- lightweight cross-call memory (all optional, safe defaults) ---
  lastScenarioKey: { type: String, default: '' },
  lastOutcome: { type: String, default: '' },
  lastCallSummary: { type: String, default: '' },
  lastCallAt: { type: Date, default: null },
  preferredLanguage: { type: String, default: '' },
  totalCalls: { type: Number, default: 0 },
  // --- Phase A: clinic platform layer ---
  clinicKey: { type: String, default: 'demo-clinic', index: true },
  // Where this patient record came from (CSV upload, Google Sheet, webhook, …).
  source: {
    type: String,
    enum: ['csv', 'sheets', 'webhook', 'manual', 'simulator'],
    default: 'manual',
  },
  // Free-form per-patient variables merged into the agent's {{variable}} context
  // (procedure, test_name, surgery_date, ward, doctor, …).
  variables: { type: mongoose.Schema.Types.Mixed, default: {} },
  createdAt: { type: Date, default: Date.now },
});

export { patientSchema };

// Register this schema on any Mongoose connection (the tenant router uses it to
// serve Patient from a clinic-owned database). Returns the bound model.
export function registerPatientModel(conn) {
  return conn.models.Patient || conn.model('Patient', patientSchema);
}

// Default-connection model — kept for one-off scripts (seed/cleanup).
export const Patient = mongoose.models.Patient || mongoose.model('Patient', patientSchema);