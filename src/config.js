// Reads the optional .slopcheckrc.json and decides which files and rules are used.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RULES } from './rules.js';

const CONFIG_FILE = '.slopcheckrc.json';

const KNOWN_KEYS = ['rules', 'ignore', 'overrides', 'maxScore', 'failOn'];
// Allowed so a config can point at a JSON schema if the project adds one later.
const ALLOWED_KEYS = ['$schema'];
const OVERRIDE_KEYS = ['files', 'rules'];

export const DEFAULT_IGNORE = [
  '**/node_modules/**',
  '**/vendor/**',
  '**/dist/**',
  '**/build/**',
  '**/out/**',
  '**/coverage/**',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  '*.lock',
  '*.min.js',
  '*.map',
  '*.snap',
  '*.gen.*',
  '*.generated.*',
  // Generated and committed by the toolchain, so their lines are not a change anyone wrote (#40).
  '*.pb.go',
  '*_pb2.py',
  '*_pb2_grpc.py',
  '*.g.dart',
  '*.freezed.dart',
  '*.pb.dart',
  '*.pbenum.dart',
  '*.pbgrpc.dart',
  '*.pbjson.dart',
];

// Globs already split into parts. A pattern is checked against every file, so it is
// split once.
const parsedGlobs = new Map();

// Splits a glob into parts: `**/` (any folders, or none), `**` (anything), `*` (anything
// inside one folder name), `?` (one character that is not `/`) and plain characters.
// The plain text at the end is kept apart as `ending`, because most paths can be
// ruled out by checking how they end.
function parseGlob(pattern) {
  const parts = [];
  let i = 0;
  while (i < pattern.length) {
    if (pattern.startsWith('**/', i)) {
      parts.push({ type: 'folders' });
      i += 3;
    } else if (pattern.startsWith('**', i)) {
      parts.push({ type: 'anything' });
      i += 2;
    } else if (pattern[i] === '*') {
      parts.push({ type: 'name' });
      i += 1;
    } else if (pattern[i] === '?') {
      parts.push({ type: 'one' });
      i += 1;
    } else {
      parts.push({ type: 'char', char: pattern[i] });
      i += 1;
    }
  }

  let ending = '';
  while (parts.length > 0 && parts[parts.length - 1].type === 'char') {
    ending = parts.pop().char + ending;
  }
  return { parts, ending };
}

// True when the whole path matches the glob. A regular expression here can take
// exponential time on a pattern such as `**/**/**/x`, and a pull request controls the
// patterns in `.slopcheckrc.json` (#169). So this works from the last part back to the
// first, and checks each part against each path position once.
function globMatches(pattern, path) {
  let glob = parsedGlobs.get(pattern);
  if (!glob) {
    glob = parseGlob(pattern);
    parsedGlobs.set(pattern, glob);
  }
  if (!path.endsWith(glob.ending)) {
    return false;
  }

  const rest = path.slice(0, path.length - glob.ending.length);
  const size = rest.length;
  // after[j] is 1 when the parts after the current one match rest.slice(j).
  let after = new Uint8Array(size + 1);
  let here = new Uint8Array(size + 1);
  after[size] = 1;

  for (let i = glob.parts.length - 1; i >= 0; i -= 1) {
    const type = glob.parts[i].type;
    const char = glob.parts[i].char;
    // For `**/`: some `/` at or after j ends the folders and the rest matches after it.
    let folderEndAhead = false;

    for (let j = size; j >= 0; j -= 1) {
      const atEnd = j === size;
      if (type === 'char') {
        here[j] = !atEnd && rest[j] === char && after[j + 1] ? 1 : 0;
      } else if (type === 'one') {
        here[j] = !atEnd && rest[j] !== '/' && after[j + 1] ? 1 : 0;
      } else if (type === 'name') {
        here[j] = after[j] || (!atEnd && rest[j] !== '/' && here[j + 1]) ? 1 : 0;
      } else if (type === 'anything') {
        here[j] = after[j] || (!atEnd && here[j + 1]) ? 1 : 0;
      } else {
        if (!atEnd && rest[j] === '/' && after[j + 1]) {
          folderEndAhead = true;
        }
        here[j] = after[j] || folderEndAhead ? 1 : 0;
      }
    }

    const swap = after;
    after = here;
    here = swap;
  }
  return after[0] === 1;
}

export function matchGlob(pattern, path) {
  let normalizedPattern = pattern.replace(/^\.?\//, '');

  // A trailing slash means the entire folder should be ignored.
  if (normalizedPattern.endsWith('/')) {
    normalizedPattern += '**';
  }

  // A plain name should match both files and folders at any depth.
  if (!normalizedPattern.includes('/')) {
    const filePattern = `**/${normalizedPattern}`;
    const matchesFile = globMatches(filePattern, path);

    const isPlainName = !/[*?]/.test(normalizedPattern);
    const matchesFolder = isPlainName
      && globMatches(`${filePattern}/**`, path);

    return matchesFile || matchesFolder;
  }

  return globMatches(normalizedPattern, path);
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Number of single-character edits between two short strings.
function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[b.length];
}

// The known key a mistyped key most likely meant, or null if none is close.
function suggestKey(key, knownKeys = KNOWN_KEYS) {
  const lower = key.toLowerCase();
  let best = null;
  let bestDistance = 3;
  for (const known of knownKeys) {
    const distance = editDistance(lower, known.toLowerCase());
    if (distance < bestDistance) {
      best = known;
      bestDistance = distance;
    }
  }
  return best;
}

function readRules(rawRules, knownIds, warnings, location) {
  const rules = {};
  for (const [id, value] of Object.entries(rawRules)) {
    if (!knownIds.includes(id)) {
      warnings.push(`unknown rule "${id}" in ${location}`);
    } else if (value !== 'on' && value !== 'off') {
      warnings.push(`rule "${id}" in ${location} must be "on" or "off"`);
    } else {
      rules[id] = value;
    }
  }
  return rules;
}

function readOverrides(rawOverrides, knownIds, warnings) {
  if (rawOverrides === undefined) {
    return [];
  }
  if (!Array.isArray(rawOverrides)) {
    warnings.push(`"overrides" in ${CONFIG_FILE} must be a list of override entries`);
    return [];
  }

  const overrides = [];
  for (let i = 0; i < rawOverrides.length; i += 1) {
    const entry = rawOverrides[i];
    const location = `overrides[${i}] of ${CONFIG_FILE}`;
    if (!isPlainObject(entry)) {
      warnings.push(`overrides[${i}] in ${CONFIG_FILE} must be an object`);
      continue;
    }

    for (const key of Object.keys(entry)) {
      if (!OVERRIDE_KEYS.includes(key)) {
        const suggestion = suggestKey(key, OVERRIDE_KEYS);
        const hint = suggestion ? `. Did you mean "${suggestion}"?` : '';
        warnings.push(`unknown key "${key}" in ${location}${hint}`);
      }
    }

    const hasFiles = Array.isArray(entry.files)
      && entry.files.length > 0
      && entry.files.every((item) => typeof item === 'string' && item !== '');
    if (!hasFiles) {
      warnings.push(`"files" in ${location} must be a non-empty list of patterns`);
    }

    let rules = {};
    if (!isPlainObject(entry.rules)) {
      warnings.push(`"rules" in ${location} must be an object such as { "em-dash": "off" }`);
    } else {
      rules = readRules(entry.rules, knownIds, warnings, location);
    }

    if (hasFiles && Object.keys(rules).length > 0) {
      overrides.push({ files: [...entry.files], rules });
    }
  }
  return overrides;
}

export function loadConfig(rootDir) {
  const config = { rules: {}, ignore: [], overrides: [], maxScore: null, failOn: null, warnings: [], errors: [] };
  const path = join(rootDir, CONFIG_FILE);
  if (!existsSync(path)) {
    return config;
  }

  let raw;
  try {
    const content = readFileSync(path, 'utf8');
    raw = JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch (error) {
    config.errors.push(`could not read ${CONFIG_FILE}: ${error.message}`);
    return config;
  }

  if (!isPlainObject(raw)) {
    config.errors.push(`${CONFIG_FILE} must hold a JSON object`);
    return config;
  }
  for (const key of Object.keys(raw)) {
    if (!KNOWN_KEYS.includes(key) && !ALLOWED_KEYS.includes(key)) {
      const suggestion = suggestKey(key);
      const hint = suggestion ? `. Did you mean "${suggestion}"?` : '';
      config.warnings.push(`unknown key "${key}" in ${CONFIG_FILE}${hint}`);
    }
  }

  const knownIds = RULES.map((rule) => rule.id);
  if (raw.rules !== undefined) {
    if (!isPlainObject(raw.rules)) {
      config.warnings.push(`"rules" in ${CONFIG_FILE} must be an object such as { "em-dash": "on" }`);
    } else {
      config.rules = readRules(raw.rules, knownIds, config.warnings, CONFIG_FILE);
    }
  }

  if (raw.ignore !== undefined) {
    const isList = Array.isArray(raw.ignore) && raw.ignore.every((item) => typeof item === 'string');
    if (isList) {
      config.ignore = raw.ignore;
    } else {
      config.warnings.push(`"ignore" in ${CONFIG_FILE} must be a list of patterns`);
    }
  }

  config.overrides = readOverrides(raw.overrides, knownIds, config.warnings);

  if (raw.failOn !== undefined) {
    if (typeof raw.failOn === 'string' && ['high', 'medium', 'low'].includes(raw.failOn)) {
      config.failOn = raw.failOn;
    } else {
      config.errors.push(`"failOn" in ${CONFIG_FILE} must be "high", "medium" or "low"`);
    }
  }  if (raw.maxScore !== undefined) {
    if (Number.isInteger(raw.maxScore) && raw.maxScore >= 0 && raw.maxScore <= 100) {
      config.maxScore = raw.maxScore;
    } else {
      config.errors.push(`"maxScore" in ${CONFIG_FILE} must be a whole number from 0 to 100`);
    }
  }

  return config;
}

export function enabledRules(config, path) {
  const enabled = new Set();
  for (const rule of RULES) {
    const setting = config.rules[rule.id];
    if (setting === 'on' || (setting === undefined && rule.defaultOn)) {
      enabled.add(rule.id);
    }
  }
  if (!path || !config.overrides?.length) {
    return enabled;
  }
  for (const override of config.overrides) {
    if (!override.files.some((pattern) => matchGlob(pattern, path))) {
      continue;
    }
    for (const [id, value] of Object.entries(override.rules)) {
      if (value === 'on') {
        enabled.add(id);
      } else if (value === 'off') {
        enabled.delete(id);
      }
    }
  }
  return enabled;
}

export function isIgnored(path, config) {
  for (const pattern of [...DEFAULT_IGNORE, ...config.ignore]) {
    if (matchGlob(pattern, path)) {
      return true;
    }
  }
  return false;
}
