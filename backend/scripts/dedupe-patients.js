// Opt-in cleanup for duplicate Patient rows that share one phone number.
//
//   npm run dedupe:patients             # dry run (default, changes nothing)
//   npm run dedupe:patients -- --apply  # merge + re-point calls, then delete dupes
//
// Canonical record = newest Patient for the normalized phone — exactly the one
// findOrCreatePatientByPhone() picks at runtime, so nothing becomes orphaned.
// Blank fields on the canonical row are filled from the older duplicates, every
// call is re-pointed, then the duplicates are removed. No call data is deleted.

import 'dotenv/config';
import mongoose from 'mongoose';
import { normalizePhone } from '../src/utils/phone.js';

import { resolveModel } from '../src/services/tenantDb.js';

const Patient = resolveModel('Patient');
const Call = resolveModel('Call');

const APPLY = process.argv.includes('--apply');
const FINAL_STATUSES = ['completed', 'escalated', 'failed', 'no_answer'];

// Text/last-* fields copied into the canonical row only when it is missing them.
const MERGE_FIELDS = [
  'name',
  'language',
  'preferredLanguage',
  'caregiverName',
  'caregiverPhone',
  'email',
  'assignedNurseEmail',
  'assignedNurseName',
  'onCallDoctorPhone',
  'preferredCallTime',
  'lastScenarioKey',
  'lastOutcome',
  'lastCallSummary',
];

async function main() {
  await mongoose.connect(process.env.MONGODB_URI);

  // Newest first, so index 0 of each group is the canonical record.
  const patients = await Patient.find().sort({ createdAt: -1, _id: -1 }).lean();

  const groups = new Map();
  for (const p of patients) {
    const key = normalizePhone(p.phone) || String(p.phone || 'not-provided');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }

  let dupGroups = 0;
  let removed = 0;
  let movedCalls = 0;

  for (const [phone, docs] of groups) {
    if (docs.length < 2) continue;
    dupGroups += 1;

    const canonical = docs[0];
    const dupes = docs.slice(1);

    const patch = {};
    for (const field of MERGE_FIELDS) {
      if (patch[field] !== undefined || canonical[field]) continue;
      const donor = dupes.find((d) => d[field]);
      if (donor) patch[field] = donor[field];
    }
    if (!canonical.consentGiven && dupes.some((d) => d.consentGiven)) patch.consentGiven = true;
    if (!canonical.verified && dupes.some((d) => d.verified)) patch.verified = true;

    const counts = await Promise.all(dupes.map((d) => Call.countDocuments({ patientId: d._id })));
    const calls = counts.reduce((a, b) => a + b, 0);

    console.log(
      `${phone}: ${docs.length} records → keep "${canonical.name}" (${String(canonical._id).slice(
        -6
      )}), merge ${dupes.length}, re-point ${calls} call(s)${
        Object.keys(patch).length ? ` | fill: ${Object.keys(patch).join(', ')}` : ''
      }`
    );

    if (!APPLY) continue;

    if (Object.keys(patch).length) {
      await Patient.updateOne({ _id: canonical._id }, { $set: patch });
    }
    for (const dupe of dupes) {
      await Call.updateMany({ patientId: dupe._id }, { $set: { patientId: canonical._id } });
      await Patient.deleteOne({ _id: dupe._id });
    }
    // Keep the canonical row normalized + make totalCalls exact after the merge.
    const finalCount = await Call.countDocuments({
      patientId: canonical._id,
      status: { $in: FINAL_STATUSES },
    });
    await Patient.updateOne(
      { _id: canonical._id },
      { $set: { phone, totalCalls: Math.max(finalCount, Number(canonical.totalCalls || 0)) } }
    );

    movedCalls += calls;
    removed += dupes.length;
  }

  if (!dupGroups) {
    console.log('no duplicate patient records found');
  } else if (APPLY) {
    console.log(
      `\napplied: ${dupGroups} group(s) merged, ${removed} duplicate(s) removed, ${movedCalls} call(s) re-pointed`
    );
  } else {
    console.log(`\ndry run: ${dupGroups} duplicate group(s) found — re-run with --apply to merge`);
  }

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('[dedupe] failed:', err);
  process.exit(1);
});
