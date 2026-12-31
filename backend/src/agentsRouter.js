// Calling-agent builder API.
//
//   GET    /api/agents?clinicKey=demo-clinic   → templates + custom agents
//   POST   /api/agents                         → create a custom agent
//   PUT    /api/agents/:id                     → edit a custom agent (403 on templates)
//   POST   /api/agents/:id/duplicate           → copy any agent (template or custom)
//   DELETE /api/agents/:id                     → soft delete (active:false), never templates
//
// Safety guardrails are NOT part of this API: they live in an immutable prompt
// layer (see ai/callOrchestrator.js). Clinics can only configure instructions,
// variables, questions, red-flag rules, escalation wording and notification prefs.
import express from 'express';
import crypto from 'node:crypto';
import { Scenario } from './models/Scenario.js';
import { ALLOWED_VALUES } from './ai/tools.js';
import { slugify } from './utils/variables.js';

export const agentsRouter = express.Router();

const NOTIFY_MODES = ['urgent_only', 'issues_only', 'all_results'];
const OPERATORS = ['eq', 'in', 'neq'];
const SEVERITIES = ['urgent', 'reschedule', 'info'];
const KEY_RE = /^[a-zA-Z0-9_]+$/;
const MAX_INSTRUCTIONS = 1500;
const KNOWN_KEYS = Object.keys(ALLOWED_VALUES);

function bad(res, status, error) {
  return res.status(status).json({ ok: false, error });
}

function asStringList(value) {
  if (Array.isArray(value)) return value.map((v) => String(v ?? '').trim()).filter(Boolean);
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

function slugKey(title) {
  return `${slugify(title) || 'agent'}_${crypto.randomBytes(2).toString('hex')}`;
}

async function uniqueKey(title) {
  for (let i = 0; i < 12; i++) {
    const key = slugKey(title);
    if (!(await Scenario.exists({ key }))) return key;
  }
  return `agent_${Date.now().toString(36)}`;
}

// Validates an agent definition. Returns { ok:true, value } or { ok:false, error }.
// `partial` = true for PUT (only the fields present in the body are validated).
function validateAgentInput(body, { partial = false } = {}) {
  const input = body && typeof body === 'object' ? body : {};
  const out = {};

  // ---- title ----
  if (!partial || input.title !== undefined) {
    const title = String(input.title ?? '').trim();
    if (!title) return { ok: false, error: 'title is required' };
    out.title = title.slice(0, 120);
  }

  // ---- questions ----
  if (!partial || input.questions !== undefined) {
    const raw = Array.isArray(input.questions) ? input.questions : [];
    if (!raw.length) return { ok: false, error: 'At least one question is required' };
    const questions = [];
    const seen = new Set();
    for (let i = 0; i < raw.length; i++) {
      const q = raw[i] || {};
      const key = String(q.key ?? '').trim();
      const prompt = String(q.prompt ?? '').trim();
      const at = `questions[${i}]`;
      if (!key) return { ok: false, error: `${at}: key is required` };
      if (!KEY_RE.test(key)) {
        return { ok: false, error: `${at}: key "${key}" may only contain letters, numbers and _` };
      }
      if (seen.has(key)) return { ok: false, error: `${at}: duplicate question key "${key}"` };
      if (!prompt) return { ok: false, error: `${at}: prompt is required` };
      if (q.allowedValues !== undefined && q.allowedValues !== null && typeof q.allowedValues !== 'string' && !Array.isArray(q.allowedValues)) {
        return { ok: false, error: `${at}: allowedValues must be an array of strings` };
      }
      seen.add(key);
      questions.push({
        key,
        prompt: prompt.slice(0, 400),
        allowedValues: asStringList(q.allowedValues).map((v) => v.toLowerCase()),
      });
    }
    out.questions = questions;
  }

  // ---- red flag rules (optional) ----
  if (!partial || input.redFlagRules !== undefined) {
    const raw = Array.isArray(input.redFlagRules) ? input.redFlagRules : [];
    const questionKeys = new Set(
      (out.questions || input.questions || []).map((q) => String(q?.key ?? '').trim())
    );
    const rules = [];
    for (let i = 0; i < raw.length; i++) {
      const r = raw[i] || {};
      const at = `redFlagRules[${i}]`;
      const key = String(r.key ?? '').trim();
      const operator = String(r.operator ?? 'eq').trim();
      const severity = String(r.severity ?? 'urgent').trim();
      const reason = String(r.reason ?? '').trim();
      const values = asStringList(r.values).map((v) => v.toLowerCase());

      if (!key) return { ok: false, error: `${at}: key is required` };
      if (!questionKeys.has(key) && !KNOWN_KEYS.includes(key)) {
        return {
          ok: false,
          error: `${at}: key "${key}" must match a question key (${
            [...questionKeys].join(', ') || 'none'
          })`,
        };
      }
      if (!OPERATORS.includes(operator)) {
        return { ok: false, error: `${at}: operator must be one of ${OPERATORS.join(', ')}` };
      }
      if (!SEVERITIES.includes(severity)) {
        return { ok: false, error: `${at}: severity must be one of ${SEVERITIES.join(', ')}` };
      }
      if (!values.length) return { ok: false, error: `${at}: values must list at least one value` };
      if (!reason) return { ok: false, error: `${at}: reason is required` };
      rules.push({ key, operator, values, severity, reason: reason.slice(0, 200) });
    }
    out.redFlagRules = rules;
  }

  // ---- clinic instructions ----
  if (!partial || input.promptInstructions !== undefined) {
    const instructions = String(input.promptInstructions ?? '').trim();
    if (instructions.length > MAX_INSTRUCTIONS) {
      return {
        ok: false,
        error: `promptInstructions must be ${MAX_INSTRUCTIONS} characters or fewer`,
      };
    }
    out.promptInstructions = instructions;
  }

  // ---- notification preferences ----
  if (!partial || input.notifyMode !== undefined) {
    const mode = String(input.notifyMode ?? 'urgent_only').trim();
    if (!NOTIFY_MODES.includes(mode)) {
      return { ok: false, error: `notifyMode must be one of ${NOTIFY_MODES.join(', ')}` };
    }
    out.notifyMode = mode;
  }
  if (!partial || input.notifyChannels !== undefined) {
    const ch =
      input.notifyChannels && typeof input.notifyChannels === 'object' ? input.notifyChannels : {};
    out.notifyChannels = {
      email: ch.email === undefined ? true : Boolean(ch.email),
      slack: ch.slack === undefined ? true : Boolean(ch.slack),
      sms: ch.sms === undefined ? true : Boolean(ch.sms),
    };
  }

  // ---- passthrough fields ----
  if (!partial || input.description !== undefined) {
    out.description = String(input.description ?? '').trim().slice(0, 400);
  }
  if (!partial || input.clinicName !== undefined) {
    out.clinicName = String(input.clinicName ?? '').trim().slice(0, 120) || 'Apollo Clinic';
  }
  if (!partial || input.escalationTemplate !== undefined) {
    out.escalationTemplate = String(input.escalationTemplate ?? '').trim().slice(0, 1000);
  }
  if (!partial || input.variables !== undefined) {
    out.variables = [...new Set(asStringList(input.variables))].slice(0, 30);
  }
  if (partial && input.active !== undefined) out.active = Boolean(input.active);

  return { ok: true, value: out };
}


// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------
agentsRouter.get('/api/agents', async (req, res) => {
  try {
    const clinicKey = String(req.query.clinicKey || 'demo-clinic');
    const all = await Scenario.find({ active: true, clinicKey }).sort({ updatedAt: -1 }).lean();
    res.json({
      ok: true,
      clinicKey,
      templates: all.filter((s) => s.isTemplate),
      agents: all.filter((s) => !s.isTemplate),
      all,
    });
  } catch (err) {
    bad(res, 500, err.message);
  }
});

// ---------------------------------------------------------------------------
// Create a custom agent
// ---------------------------------------------------------------------------
agentsRouter.post('/api/agents', async (req, res) => {
  try {
    const { ok, error, value } = validateAgentInput(req.body);
    if (!ok) return bad(res, 400, error);

    const key = await uniqueKey(value.title);
    const scenario = await Scenario.create({
      ...value,
      key,
      // A clinic-created agent is never a template, and starts active.
      isTemplate: false,
      active: true,
      clinicKey: String(req.body?.clinicKey || 'demo-clinic'),
      updatedAt: new Date(),
    });
    console.log(`[agents] created "${scenario.title}" key=${scenario.key}`);
    res.json({ ok: true, agent: scenario, key: scenario.key, scenario });
  } catch (err) {
    bad(res, 500, err.message);
  }
});

// ---------------------------------------------------------------------------
// Edit a custom agent
// ---------------------------------------------------------------------------
agentsRouter.put('/api/agents/:id', async (req, res) => {
  try {
    const scenario = await Scenario.findById(req.params.id).catch(() => null);
    if (!scenario) return bad(res, 404, 'Agent not found');
    if (scenario.isTemplate) {
      return bad(res, 403, 'Cannot edit built-in template; duplicate it instead.');
    }

    const { ok, error, value } = validateAgentInput(req.body, { partial: true });
    if (!ok) return bad(res, 400, error);

    for (const [field, val] of Object.entries(value)) scenario[field] = val;
    scenario.updatedAt = new Date();
    await scenario.save();
    console.log(`[agents] updated "${scenario.title}" key=${scenario.key}`);
    res.json({ ok: true, agent: scenario, scenario });
  } catch (err) {
    bad(res, 500, err.message);
  }
});

// ---------------------------------------------------------------------------
// Duplicate (template or custom) → new custom agent
// ---------------------------------------------------------------------------
agentsRouter.post('/api/agents/:id/duplicate', async (req, res) => {
  try {
    const original = await Scenario.findById(req.params.id).catch(() => null);
    if (!original) return bad(res, 404, 'Agent not found');

    const title = `${original.title} (Copy)`.slice(0, 120);
    const key = await uniqueKey(`${original.title} copy`);
    const copy = await Scenario.create({
      key,
      title,
      description: original.description || '',
      clinicName: original.clinicName || 'Apollo Clinic',
      promptInstructions: original.promptInstructions || '',
      variables: original.variables || [],
      questions: (original.questions || []).map((q) => ({
        key: q.key,
        prompt: q.prompt,
        allowedValues: q.allowedValues || [],
      })),
      redFlagRules: (original.redFlagRules || []).map((r) => ({
        key: r.key,
        operator: r.operator,
        values: r.values || [],
        severity: r.severity,
        reason: r.reason,
      })),
      escalationTemplate: original.escalationTemplate || '',
      notifyMode: original.notifyMode || 'urgent_only',
      notifyChannels: {
        email: original.notifyChannels?.email !== false,
        slack: original.notifyChannels?.slack !== false,
        sms: original.notifyChannels?.sms !== false,
      },
      isTemplate: false,
      active: true,
      clinicKey: original.clinicKey || 'demo-clinic',
      updatedAt: new Date(),
    });
    console.log(`[agents] duplicated "${original.key}" → "${copy.key}"`);
    res.json({ ok: true, agent: copy, key: copy.key, scenario: copy });
  } catch (err) {
    bad(res, 500, err.message);
  }
});

// ---------------------------------------------------------------------------
// Soft delete a custom agent (active:false, so historic calls still resolve it)
// ---------------------------------------------------------------------------
agentsRouter.delete('/api/agents/:id', async (req, res) => {
  try {
    const scenario = await Scenario.findById(req.params.id).catch(() => null);
    if (!scenario) return bad(res, 404, 'Agent not found');
    if (scenario.isTemplate) return bad(res, 403, 'Built-in templates cannot be deleted.');

    scenario.active = false;
    scenario.updatedAt = new Date();
    await scenario.save();
    console.log(`[agents] deleted (soft) "${scenario.title}" key=${scenario.key}`);
    res.json({ ok: true, id: String(scenario._id), key: scenario.key });
  } catch (err) {
    bad(res, 500, err.message);
  }
});

