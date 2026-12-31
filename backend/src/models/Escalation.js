import mongoose from 'mongoose';

const { Schema, Types } = mongoose;

const notifiedSchema = new Schema(
  {
    role: { type: String, default: '' },
    phone: { type: String, default: '' },
    smsSid: { type: String, default: '' },
    status: { type: String, default: '' },
    // channel: sms | email | slack ; recipient holds the email / webhook for
    // non-SMS channels (phone stays populated for SMS only).
    channel: { type: String, default: 'sms' },
    recipient: { type: String, default: '' },
    mock: { type: Boolean, default: false },
    ts: { type: Date, default: Date.now },
  },
  { _id: false }
);

const escalationSchema = new Schema({
  callId: { type: Types.ObjectId, ref: 'Call', required: true },
  reason: { type: String, required: true },
  severity: { type: String, default: 'urgent' },
  notifiedTo: { type: [notifiedSchema], default: [] },
  createdAt: { type: Date, default: Date.now },
});

export { escalationSchema };

// Register the Escalation schema on a tenant connection (clinic-owned database).
export function registerEscalationModel(conn) {
  return conn.models.Escalation || conn.model('Escalation', escalationSchema);
}

// Default-connection model — kept for one-off scripts (seed/cleanup).
export const Escalation =
  mongoose.models.Escalation || mongoose.model('Escalation', escalationSchema);