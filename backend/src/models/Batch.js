import mongoose from 'mongoose';

const { Schema, Types } = mongoose;

const batchSchema = new Schema({
  name: { type: String, required: true },
  status: {
    type: String,
    enum: ['idle', 'running', 'paused', 'done', 'stopped'],
    default: 'idle',
  },
  // 'simulate' = chat-simulator driven batch (no Twilio needed)
  // 'real'     = real phone calls through Twilio + ConversationRelay
  mode: { type: String, enum: ['simulate', 'real'], default: 'simulate' },
  total: { type: Number, default: 0 },
  completed: { type: Number, default: 0 },
  escalated: { type: Number, default: 0 },
  failed: { type: Number, default: 0 },
  skipped: { type: Number, default: 0 },
  currentCallId: { type: Types.ObjectId, ref: 'Call', default: null },
  callIds: { type: [Types.ObjectId], ref: 'Call', default: [] },
  gapSeconds: { type: Number, default: 10 },
  scheduledFor: { type: Date, default: null },
  startedAt: { type: Date, default: null },
  endedAt: { type: Date, default: null },
  // --- Phase A: where the patient list came from ---
  clinicKey: { type: String, default: 'demo-clinic', index: true },
  source: { type: String, enum: ['csv', 'sheets', 'webhook', 'manual'], default: 'csv' },
  // Original Google Sheets URL for sheet imports (shown as a link in the UI).
  sheetUrl: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
});

export { batchSchema };

// Register the Batch schema on a tenant connection (clinic-owned database).
export function registerBatchModel(conn) {
  return conn.models.Batch || conn.model('Batch', batchSchema);
}

// Default-connection model — kept for one-off scripts (seed/cleanup).
export const Batch = mongoose.models.Batch || mongoose.model('Batch', batchSchema);