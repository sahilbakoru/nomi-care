import mongoose from 'mongoose';

const questionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    prompt: { type: String, required: true },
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

const scenarioSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  title: { type: String, required: true },
  description: { type: String, default: '' },
  questions: { type: [questionSchema], default: [] },
  redFlagRules: { type: [ruleSchema], default: [] },
  escalationTemplate: { type: String, default: '' },
  active: { type: Boolean, default: true },
});

export const Scenario = mongoose.models.Scenario || mongoose.model('Scenario', scenarioSchema);