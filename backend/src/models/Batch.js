import mongoose from 'mongoose';

const { Schema, Types } = mongoose;

const batchSchema = new Schema({
  name: { type: String, required: true },
  status: {
    type: String,
    enum: ['idle', 'running', 'paused', 'done', 'stopped'],
    default: 'idle',
  },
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
  createdAt: { type: Date, default: Date.now },
});

export const Batch = mongoose.models.Batch || mongoose.model('Batch', batchSchema);