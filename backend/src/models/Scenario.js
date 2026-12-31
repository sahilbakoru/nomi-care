import mongoose from 'mongoose';

const questionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    prompt: { type: String, required: true },
    // Allowed normalized values for this question. Empty = derive from
    // ALLOWED_VALUES (built-in keys) or ["yes","no","unknown"] (custom keys).
    allowedValues: { type: [String], default: [] },
  },
  { _id: false }
);

const ruleSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    operator: { type: String, enum: ['in', 'eq', 'neq'], required: true },
    values: { type: [String], default: [] },
    severity: { type: String, enum: ['urgent', 'reschedule', 'info'], required: true },
    reason: { type: String, required: true },
  },
  { _id: false }
);

const notifyChannelsSchema = new mongoose.Schema(
  {
    email: { type: Boolean, default: true },
    slack: { type: Boolean, default: true },
    sms: { type: Boolean, default: true },
  },
  { _id: false }
);

const scenarioSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  title: { type: String, required: true },
  description: { type: String, default: '' },
  // --- Phase A: clinic platform layer (all optional, backward compatible) ---
  // Built-in agents are templates: usable + duplicable, never editable/deletable.
  isTemplate: { type: Boolean, default: false },
  clinicKey: { type: String, default: 'demo-clinic', index: true },
  clinicName: { type: String, default: 'Apollo Clinic' },
  // Clinic-authored instructions. May use {{variables}}; safety guardrails are
  // enforced in a separate immutable prompt layer.
  promptInstructions: { type: String, default: '' },
  variables: { type: [String], default: [] },
  notifyMode: {
    type: String,
    enum: ['urgent_only', 'issues_only', 'all_results'],
    default: 'urgent_only',
  },
  notifyChannels: { type: notifyChannelsSchema, default: () => ({}) },
  updatedAt: { type: Date, default: Date.now },
  // --- calling agent definition ---
  questions: { type: [questionSchema], default: [] },
  redFlagRules: { type: [ruleSchema], default: [] },
  escalationTemplate: { type: String, default: '' },
  active: { type: Boolean, default: true },
});

export const Scenario = mongoose.models.Scenario || mongoose.model('Scenario', scenarioSchema);