import mongoose from 'mongoose';

// Per-clinic configuration. Lives in the DEFAULT database always (it is the
// pointer to the clinic's own database, so it can never live inside it).
const clinicSettingsSchema = new mongoose.Schema({
  clinicKey: { type: String, unique: true, default: 'demo-clinic' },
  // "default" = Nomi's demo DB · "clinic" = the clinic's own MongoDB (BYODB)
  mode: { type: String, enum: ['default', 'clinic'], default: 'default' },
  // AES-256-GCM ciphertext of the MongoDB URI — never the raw URI.
  clinicMongoUriEnc: { type: String, default: '' },
  lastTestedAt: { type: Date, default: null },
  lastTestStatus: { type: String, enum: ['', 'ok', 'failed'], default: '' },
  lastTestError: { type: String, default: '' },
  updatedAt: { type: Date, default: Date.now },
});

export { clinicSettingsSchema };
export const ClinicSettings =
  mongoose.models.ClinicSettings || mongoose.model('ClinicSettings', clinicSettingsSchema);
