import mongoose from 'mongoose';

// One row per inbound webhook patient (accepted or failed). The clinic dashboard
// reads the newest ones from GET /api/webhooks/logs.
const webhookLogSchema = new mongoose.Schema({
  clinicKey: { type: String, default: 'demo-clinic', index: true },
  scenarioKey: { type: String, default: '' },
  patientName: { type: String, default: '' },
  phone: { type: String, default: '' },
  payload: { type: mongoose.Schema.Types.Mixed, default: {} },
  status: { type: String, enum: ['accepted', 'failed'], default: 'accepted' },
  error: { type: String, default: '' },
  callId: { type: mongoose.Schema.Types.ObjectId, ref: 'Call', default: null },
  createdAt: { type: Date, default: Date.now },
});

export { webhookLogSchema };

// Register the WebhookLog schema on a tenant connection (clinic-owned database).
export function registerWebhookLogModel(conn) {
  return conn.models.WebhookLog || conn.model('WebhookLog', webhookLogSchema);
}

// Default-connection model — kept for one-off scripts (seed/cleanup).
export const WebhookLog =
  mongoose.models.WebhookLog || mongoose.model('WebhookLog', webhookLogSchema);
