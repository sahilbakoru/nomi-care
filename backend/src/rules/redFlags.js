// Deterministic extraction + red-flag evaluation.
// The LLM can propose an answer, but these rules are the final source of truth.

function includesAny(text, words) {
  return words.some((w) => text.includes(w));
}

export function normalizeAnswer(raw = '', key = '') {
  const text = String(raw).toLowerCase().trim();

  // Negation check first so "nahi, fever nahi" doesn't trigger "fever"
  const isNegated = includesAny(text, [
    'no', 'not', 'none', 'never', 'nahi', 'nahin', 'nah', 'bilkul nahi',
    'kuch nahi', 'koi nahi', 'negative', 'bina', 'without'
  ]);

  if (key === 'fever') {
    if (isNegated) return { normalized: 'no', confidence: 0.92 };
    if (includesAny(text, ['mild', 'little', 'slight', 'low', 'thoda', 'halka', 'raat ko', 'yes', 'haan', 'ha', 'ji', 'fever'])) {
      return { normalized: 'mild', confidence: 0.9 };
    }
    return { normalized: 'unknown', confidence: 0.4 };
  }

  if (key === 'pain') {
    if (isNegated) return { normalized: 'no', confidence: 0.9 };
    if (includesAny(text, ['severe', 'bad', 'unbearable', 'bahut', 'zyada', 'tez', 'high'])) {
      return { normalized: 'severe', confidence: 0.9 };
    }
    if (includesAny(text, ['moderate', 'medium', 'okay-ish', 'medium pain'])) {
      return { normalized: 'moderate', confidence: 0.85 };
    }
    if (includesAny(text, ['mild', 'normal', 'slight', 'little', 'sore', 'thoda', 'halka', 'theek', 'ok'])) {
      return { normalized: 'mild', confidence: 0.85 };
    }
    return { normalized: 'unknown', confidence: 0.4 };
  }

  if (key === 'swelling') {
    if (isNegated) return { normalized: 'no', confidence: 0.92 };
    if (includesAny(text, ['yes', 'haan', 'ha', 'swelling', 'swollen', 'sujan', 'sujhan', 'redness', 'laal'])) {
      return { normalized: 'yes', confidence: 0.9 };
    }
    return { normalized: 'unknown', confidence: 0.4 };
  }

  if (key === 'fasted') {
    if (isNegated) return { normalized: 'no', confidence: 0.9 };
    if (includesAny(text, ['yes', 'haan', 'ate', 'eaten', 'drank', 'tea', 'chai', 'biscuit', 'food', 'khana', 'nashta', 'coffee'])) {
      return { normalized: 'yes', confidence: 0.9 };
    }
    if (includesAny(text, ['only water', 'sirf paani', 'water only', 'nothing'])) {
      return { normalized: 'no', confidence: 0.85 };
    }
    return { normalized: 'unknown', confidence: 0.4 };
  }

  if (key === 'meds') {
    if (isNegated) return { normalized: 'no', confidence: 0.9 };
    if (includesAny(text, ['yes', 'haan', 'taken', 'took', 'liya', 'le liya', 'done'])) {
      return { normalized: 'yes', confidence: 0.9 };
    }
    return { normalized: 'unknown', confidence: 0.4 };
  }

  if (key === 'steady') {
    if (isNegated || includesAny(text, ['dizzy', 'unsteady', 'weak', 'chakkar', 'kamzor', 'gir'])) {
      return { normalized: 'no', confidence: 0.9 };
    }
    if (includesAny(text, ['yes', 'fine', 'ok', 'okay', 'steady', 'theek', 'accha'])) {
      return { normalized: 'yes', confidence: 0.9 };
    }
    return { normalized: 'unknown', confidence: 0.4 };
  }

  return { normalized: 'unknown', confidence: 0.3 };
}

const LOW_CONFIDENCE = 0.55;

export function evaluateRedFlags(scenario, answers) {
  const flags = [];
  const seen = new Set();
  const answerMap = new Map((answers || []).map((a) => [a.key, a]));

  const push = (flag) => {
    if (seen.has(flag.key)) return;
    seen.add(flag.key);
    flags.push(flag);
  };

  const rules = scenario?.redFlagRules || [];

  for (const rule of rules) {
    const ans = answerMap.get(rule.key);
    if (!ans) continue;

    const val = String(ans.normalized || 'unknown').toLowerCase();
    const values = (rule.values || []).map((v) => String(v).toLowerCase());
    const confidence = typeof ans.confidence === 'number' ? ans.confidence : 1;

    let hit = false;
    if (rule.operator === 'neq') hit = !values.includes(val);
    else hit = values.includes(val); // 'eq' and 'in' behave the same for a single value

    // Safety rule: unknown or low-confidence answer on any checked question
    // must also trigger escalation rather than being guessed as okay.
    const isUnknown = val === 'unknown' || confidence < LOW_CONFIDENCE;

    if (hit && !isUnknown) {
      push({
        reason: rule.reason,
        severity: rule.severity || 'urgent',
        key: rule.key,
      });
    } else if (isUnknown) {
      push({
        reason: `Unclear answer for ${rule.key}`,
        severity: rule.severity || 'urgent',
        key: rule.key,
      });
    }
  }

  // Questions that have no explicit rule still must not be silently ignored:
  // an unclear answer there escalates as "urgent".
  const ruleKeys = new Set(rules.map((r) => r.key));
  for (const ans of answers || []) {
    if (ruleKeys.has(ans.key)) continue;
    const val = String(ans.normalized || 'unknown').toLowerCase();
    const confidence = typeof ans.confidence === 'number' ? ans.confidence : 1;
    if (val === 'unknown' || confidence < LOW_CONFIDENCE) {
      push({
        reason: `Unclear answer for ${ans.key}`,
        severity: 'urgent',
        key: ans.key,
      });
    }
  }

  return flags;
}