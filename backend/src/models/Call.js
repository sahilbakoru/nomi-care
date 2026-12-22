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
  startedAt: { type: Date, default: null },
  endedAt: { type: Date, default: null },
  outcome: { type: String, default: '' },
  summary: { type: String, default: '' },
  transcript: { type: [transcriptSchema], default: [] },
  answers: { type: [answerSchema], default: [] },
  redFlags: { type: [redFlagSchema], default: [] },
  auditEvents: { type: [auditSchema], default: [] },
  createdAt: { type: Date, default: Date.now },
});

export const Call = mongoose.models.Call || mongoose.model('Call', callSchema);