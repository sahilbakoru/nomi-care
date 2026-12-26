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
  createdAt: { type: Date, default: Date.now },
});

export const Patient = mongoose.models.Patient || mongoose.model('Patient', patientSchema);