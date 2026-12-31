import mongoose from 'mongoose';

const { Schema, Types } = mongoose;

const transcriptSchema = new Schema(
  {
    speaker: { type: String, enum: ['nomi', 'patient'], required: true },
    text: { type: String, required: true },
    ts: { type: Date, default: Date.now },
  },
  { _id: false }
);

const answerSchema = new Schema(
  {
    key: { type: String, required: true },
    raw: { type: String, default: '' },
    normalized: { type: String, default: 'unknown' },
    confidence: { type: Number, default: 0 },
    ts: { type: Date, default: Date.now },
  },
  { _id: false }
);

const redFlagSchema = new Schema(
  {
    reason: { type: String, required: true },
    severity: { type: String, default: 'urgent' },
    ts: { type: Date, default: Date.now },
  },
  { _id: false }
);

const auditSchema = new Schema(
  {
    type: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, default: {} },
    ts: { type: Date, default: Date.now },
  },
  { _id: false }
);

// One outbound notification (sms / email / slack) produced by escalation routing.
const notificationSchema = new Schema(
  {
    channel: { type: String, enum: ['sms', 'email', 'slack'], required: true },
    role: { type: String, default: '' },
    recipient: { type: String, default: '' },
    status: { type: String, default: '' },
    id: { type: String, default: '' },
    error: { type: String, default: '' },
    mock: { type: Boolean, default: false },
    ts: { type: Date, default: Date.now },
  },
  { _id: false }
);

// Actions taken by a human (nurse) on the review page.
const actionSchema = new Schema(
  {
    type: {
      type: String,
      enum: ['acknowledge', 'resolve', 'schedule_callback', 'book_reschedule'],
      required: true,
    },
    by: { type: String, default: 'nurse' },
    note: { type: String, default: '' },
    ts: { type: Date, default: Date.now },
  },
  { _id: false }
);

// Cal.com booking (reschedule for the patient, or a nurse follow-up call).
const bookingSchema = new Schema(
  {
    id: { type: String, default: '' },
    slotIso: { type: String, default: '' },
    eventType: { type: String, default: '' },
    link: { type: String, default: '' },
    mock: { type: Boolean, default: false },
    // Why a mock booking was created (Cal.com not connected / API error) — shown
    // as the hint next to "Mock booking …" in the UI.
    warning: { type: String, default: '' },
    error: { type: String, default: '' },
    ts: { type: Date, default: Date.now },
  },
  { _id: false }
);

const callSchema = new Schema({
  batchId: { type: Types.ObjectId, ref: 'Batch', default: null },
  twilioCallSid: { type: String, default: '' },
  patientId: { type: Types.ObjectId, ref: 'Patient', required: true },
  scenarioKey: { type: String, required: true },
  status: {
    type: String,
    enum: [
      'queued',
      'ringing',
      'in_progress',
      'completed',
      'escalated',
      'failed',
      'no_answer',
      'skipped_unverified',
      'skipped_no_consent',
    ],
    default: 'queued',
  },
  currentStep: { type: Number, default: 0 },
  reason: { type: String, default: '', maxlength: 200 },
  language: { type: String, default: 'en-IN' },
  // {{variables}} for this call (procedure, test_name, ward, …). Merged over the
  // patient's stored variables when the prompt / greeting / escalation is built.
  variables: { type: Schema.Types.Mixed, default: {} },
  startedAt: { type: Date, default: null },
  endedAt: { type: Date, default: null },
  outcome: { type: String, default: '' },
  summary: { type: String, default: '' },
  transcript: { type: [transcriptSchema], default: [] },
  answers: { type: [answerSchema], default: [] },
  redFlags: { type: [redFlagSchema], default: [] },
  auditEvents: { type: [auditSchema], default: [] },
  // --- post-call workflow ---
  nurseStatus: {
    type: String,
    enum: ['none', 'escalated', 'in_review', 'resolved', 'follow_up_scheduled'],
    default: 'none',
  },
  notifications: { type: [notificationSchema], default: [] },
  actions: { type: [actionSchema], default: [] },
  booking: { type: bookingSchema, default: null },
  followUpBooking: { type: bookingSchema, default: null },
  // --- patient memory (cross-call context injected at call start) ---
  memoryUsed: { type: Boolean, default: false },
  memorySummaryLoaded: { type: String, default: '' },
  patientPriorCallCount: { type: Number, default: 0 },
  // Set once the patient snapshot has been written for this call (idempotency).
  memoryUpdated: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});

export { callSchema };

// Register the Call schema on a tenant connection (clinic-owned database).
export function registerCallModel(conn) {
  return conn.models.Call || conn.model('Call', callSchema);
}

// Default-connection model — kept for one-off scripts (seed/cleanup).
export const Call = mongoose.models.Call || mongoose.model('Call', callSchema);