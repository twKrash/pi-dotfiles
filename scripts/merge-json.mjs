#!/usr/bin/env node
// chezmoi modify_ helper: reads the live JSON file on stdin, writes the merged file to stdout.
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const [kind, sourcePath, profilePath] = process.argv.slice(2);
if (!['settings', 'mcp', 'pi-goal', 'pi-lens', 'claude', 'permission'].includes(kind) || !sourcePath) {
  console.error('usage: merge-json.mjs settings|mcp|pi-goal|pi-lens|claude|permission SOURCE [PROFILE] <current.json >merged.json');
  process.exit(2);
}
const targetPath = 'current file';
// org_workflow (chezmoi data): the organization's plugins supply the dev workflow (guard, gates, review gate).
const ORG_WORKFLOW = process.env.PI_DOTFILES_ORG_WORKFLOW === '1';
const ORG_REPLACED_EXTENSIONS = ['~/.pi/agent/extensions/code-standards-guard.js', '~/.pi/agent/extensions/code-gates.js'];
function readJson(file) {
  const text = fs.readFileSync(file, 'utf8');
  try { return JSON.parse(text); }
  catch (error) { throw new Error(`Invalid JSON in ${file}: ${error.message}`); }
}
const source = readJson(sourcePath);
const profile = profilePath ? readJson(profilePath) : {};
let current = {};
const currentText = fs.readFileSync(0, 'utf8');
try { if (currentText.trim()) current = JSON.parse(currentText); }
catch (error) { throw new Error(`Invalid JSON in ${targetPath}: ${error.message}`); }
if (!current || Array.isArray(current) || typeof current !== 'object') throw new Error(`${targetPath} must contain a JSON object`);
const next = structuredClone(current);

function mergeDefaults(dst, src, prefix = '') {
  for (const [key, value] of Object.entries(src)) {
    const label = prefix ? `${prefix}.${key}` : key;
    if (!(key in dst)) dst[key] = value;
    else if (value && typeof value === 'object' && !Array.isArray(value) && dst[key] && typeof dst[key] === 'object' && !Array.isArray(dst[key])) mergeDefaults(dst[key], value, label);
    // A local list that already holds every repo entry is not a conflict.
    else if (Array.isArray(value) && Array.isArray(dst[key]) && value.every((item) => dst[key].some((own) => isDeepStrictEqual(own, item)))) continue;
    else if (JSON.stringify(dst[key]) !== JSON.stringify(value)) {
      console.error(`pi-dotfiles: keeping local ${label}`);
    }
  }
}

// Permission policy merge (pi-permission-system semantics). A rule is "allow" | "ask" | "deny" or
// {action, reason}; a surface is a rule or a pattern map; within a map the last matching rule wins and an
// unmatched surface falls back to permission["*"] ("ask" when absent). A bare path/external_directory key
// expands into its _read/_write keys, its rules running before theirs.
// A fresh install (no live file) gets every repo default. An existing file is only ever tightened: a
// missing repo deny/ask rule is added (appended, so it wins) only if it is stricter than what that
// surface decides by default, and an "ask" never lands where a local deny could match before it.
// Repo allow rules, string-vs-map mismatches, non-permission keys and every local value are left alone.
const RANK = { allow: 0, ask: 1, deny: 2 };
const BARE = { path_read: 'path', path_write: 'path', external_directory_read: 'external_directory', external_directory_write: 'external_directory' };
const isMap = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && !('action' in value);
const action = (rule) => (rule && typeof rule === 'object' ? rule.action : rule);
const hasDeny = (surface) => (isMap(surface) ? Object.values(surface).some((rule) => action(rule) === 'deny') : action(surface) === 'deny');
// What a surface decides when none of its own patterns match.
function fallbackOf(surface, fallback) {
  if (!isMap(surface)) return action(surface);
  return Object.hasOwn(surface, '*') ? action(surface['*']) : fallback;
}
// A rule may be added where `base` is the current decision and a local deny may match earlier (`denied`).
function tightens(rule, base, denied) {
  const wanted = action(rule);
  if (!Object.hasOwn(RANK, wanted) || !Object.hasOwn(RANK, base)) return false;
  return RANK[wanted] > RANK[base] && !(wanted === 'ask' && denied);
}
function tightenMap(local, repo, base, denied, label) {
  const ownBase = fallbackOf(local, base);
  const ownDenied = denied || hasDeny(local);
  for (const [pattern, rule] of Object.entries(repo)) {
    if (Object.hasOwn(local, pattern)) {
      if (!isDeepStrictEqual(local[pattern], rule)) console.error(`pi-dotfiles: keeping local ${label}.${pattern}`);
    } else if (tightens(rule, ownBase, ownDenied)) local[pattern] = rule;
  }
}
function tightenPermission(local, repo) {
  const fallback = Object.hasOwn(local, '*') ? action(local['*']) : 'ask';
  for (const [name, repoSurface] of Object.entries(repo)) {
    // The plugin copies top-level mcp__* rules after every `mcp` rule, where an ask could override a local deny.
    if (name.startsWith('mcp__')) continue;
    const label = `permission.${name}`;
    const bare = Object.hasOwn(local, BARE[name]) ? local[BARE[name]] : undefined;
    const base = bare === undefined ? fallback : fallbackOf(bare, fallback);
    const denied = bare !== undefined && hasDeny(bare);
    if (!Object.hasOwn(local, name)) {
      if (!isMap(repoSurface)) {
        if (tightens(repoSurface, name === '*' ? 'ask' : base, denied)) local[name] = repoSurface;
        continue;
      }
      const added = {};
      tightenMap(added, repoSurface, base, denied, label);
      if (Object.keys(added).length) local[name] = added;
    } else if (isMap(local[name]) && isMap(repoSurface)) tightenMap(local[name], repoSurface, base, denied, label);
    else if (!isDeepStrictEqual(local[name], repoSurface)) console.error(`pi-dotfiles: keeping local ${label}`);
  }
}

  if (kind === 'settings') {
    if (next.packages !== undefined && !Array.isArray(next.packages)) throw new Error(`${targetPath}: packages must be an array`);
    if (source.packages !== undefined && !Array.isArray(source.packages)) throw new Error(`${sourcePath}: packages must be an array`);
    if (profile.packages !== undefined && !Array.isArray(profile.packages)) throw new Error(`${profilePath}: packages must be an array`);
    const oldPackages = Array.isArray(next.packages) ? next.packages : [];
    next.packages = [...new Set([...oldPackages, ...(source.packages ?? []), ...(profile.packages ?? [])])];
    // Existing installs treat the old Git ref and canonical npm ref as separate packages.
    if (next.packages.includes('npm:pi-subagents')) {
      next.packages = next.packages.filter((pkg) => pkg !== 'git:github.com/nicobailon/pi-subagents');
    }
    // The @next tag lagged latest and the shared ~/.context-mode DB outgrew its schema.
    if (next.packages.includes('npm:context-mode')) {
      next.packages = next.packages.filter((pkg) => pkg !== 'npm:context-mode@next');
    }
    if (source.compaction) mergeDefaults(next, { compaction: source.compaction });
    if (profile.defaultProvider === 'claude-bridge') {
      // Both packages register the same provider. Keep local bridge pins and filters.
      const sourceOf = (pkg) => typeof pkg === 'string' ? pkg : pkg?.source;
      const bridge = 'npm:pi-claude-bridge';
      const installed = oldPackages.find((pkg) => /^npm:pi-claude-bridge(?:@|$)/.test(sourceOf(pkg)));
      next.packages = next.packages.filter((pkg) =>
        !/^npm:pi-claude-agent-sdk(?:@|$)/.test(sourceOf(pkg)) &&
        !(installed && installed !== bridge && pkg === bridge));
      if (next.defaultProvider === 'anthropic') next.defaultProvider = profile.defaultProvider;
      if ((!next.defaultProvider || next.defaultProvider === profile.defaultProvider) &&
          /^claude-(sonnet|opus)-5-[56]$/.test(next.defaultModel)) next.defaultModel = profile.defaultModel;
    }
    if (source.subagents) {
      if (next.subagents !== undefined && (!next.subagents || typeof next.subagents !== 'object' || Array.isArray(next.subagents))) throw new Error(`${targetPath}: subagents must be an object`);
      if (!next.subagents) next.subagents = {};
      // The code-standards guard must reach subagents: repo extension and skill entries are added to
      // existing local lists (keeping every local entry) before the defaults merge compares them.
      const addMissing = (local, repo) => [...new Set([...local, ...repo])];
      // An org_workflow machine gets the guard and code-gates from the organization's plugins instead.
      if (ORG_WORKFLOW && Array.isArray(source.subagents.defaultSubagentOnlyExtensions)) {
        source.subagents.defaultSubagentOnlyExtensions = source.subagents.defaultSubagentOnlyExtensions.filter((ext) => !ORG_REPLACED_EXTENSIONS.includes(ext));
      }
      const repoExtensions = source.subagents.defaultSubagentOnlyExtensions;
      if (Array.isArray(repoExtensions) && Array.isArray(next.subagents.defaultSubagentOnlyExtensions)) {
        next.subagents.defaultSubagentOnlyExtensions = addMissing(next.subagents.defaultSubagentOnlyExtensions, repoExtensions);
      }
      for (const [role, values] of Object.entries(source.subagents.agentOverrides ?? {})) {
        const local = next.subagents.agentOverrides?.[role];
        if (Array.isArray(values.skills) && Array.isArray(local?.skills)) local.skills = addMissing(local.skills, values.skills);
      }
      mergeDefaults(next.subagents, source.subagents, 'subagents');
    }
    // Profiles may set main-session defaults, but preserve unrelated local choices.
    for (const field of ['defaultProvider', 'defaultModel']) {
      if (profile[field] !== undefined && next[field] === undefined) next[field] = profile[field];
    }
    const roleOverrides = profile.subagents?.agentOverrides;
    if (roleOverrides !== undefined && (!roleOverrides || typeof roleOverrides !== 'object' || Array.isArray(roleOverrides))) throw new Error(`${profilePath}: subagents.agentOverrides must be an object`);
    if (roleOverrides) {
      if (next.subagents !== undefined && (!next.subagents || typeof next.subagents !== 'object' || Array.isArray(next.subagents))) throw new Error(`${targetPath}: subagents must be an object`);
      if (!next.subagents) next.subagents = {};
      if (next.subagents.agentOverrides !== undefined && (!next.subagents.agentOverrides || typeof next.subagents.agentOverrides !== 'object' || Array.isArray(next.subagents.agentOverrides))) throw new Error(`${targetPath}: subagents.agentOverrides must be an object`);
      if (!next.subagents.agentOverrides) next.subagents.agentOverrides = {};
      for (const [role, values] of Object.entries(roleOverrides)) {
        if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error(`${profilePath}: agentOverrides.${role} must be an object`);
        const currentRole = next.subagents.agentOverrides[role] ?? {};
        if (!currentRole || typeof currentRole !== 'object' || Array.isArray(currentRole)) throw new Error(`${targetPath}: subagents.agentOverrides.${role} must be an object`);
        next.subagents.agentOverrides[role] = {...currentRole};
        for (const field of ['model', 'thinking']) {
          if (values[field] !== undefined) next.subagents.agentOverrides[role][field] = values[field];
        }
      }
    }
  } else if (kind === 'permission') {
    // Only a missing live file is fresh: the plugin reads an existing blank file as "ask everything".
    if (process.env.PI_DOTFILES_FRESH === '1') mergeDefaults(next, source);
    else if (next.permission !== undefined && !isMap(next.permission)) console.error('pi-dotfiles: keeping local permission');
    else {
      const permission = next.permission ?? {};
      tightenPermission(permission, source.permission ?? {});
      if (next.permission !== undefined || Object.keys(permission).length) next.permission = permission;
    }
  } else if (kind === 'claude') {
    // Core instructions forbid harness auto-memory, so this key is enforced, not a default.
    if ('autoMemoryEnabled' in source) next.autoMemoryEnabled = source.autoMemoryEnabled;
    // Add missing repo defaults (plugins, marketplaces, status line); local values win.
    const { hooks, ...defaults } = source;
    mergeDefaults(next, defaults);
    // An org_workflow machine gets these hooks from the organization's plugins; adding them too would run each twice.
    // The draft-message hook is the exception: no organization plugin ships it.
    const repoHooks = Object.fromEntries(Object.entries(hooks ?? {})
      .map(([event, groups]) => [event, ORG_WORKFLOW ? groups.filter((group) => group.hooks.every((hook) => hook.command.includes('/draft-message-hook.mjs'))) : groups])
      .filter(([, groups]) => groups.length));
    // Repo hooks are added once, identified by matcher and command (the same command under another
    // matcher would not fire for the repo's tools); local hooks are never changed or removed.
    for (const [event, groups] of Object.entries(repoHooks)) {
      if (next.hooks !== undefined && (!next.hooks || typeof next.hooks !== 'object' || Array.isArray(next.hooks))) throw new Error(`${targetPath}: hooks must be an object`);
      next.hooks ??= {};
      if (next.hooks[event] !== undefined && !Array.isArray(next.hooks[event])) throw new Error(`${targetPath}: hooks.${event} must be an array`);
      next.hooks[event] ??= [];
      // Malformed local groups are left as they are; they just hold no commands to match.
      const key = (group, hook) => JSON.stringify([group?.matcher ?? '', hook?.command]);
      const present = new Set(next.hooks[event].flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : []).map((hook) => key(group, hook))));
      for (const group of groups) {
        if (!group.hooks.some((hook) => present.has(key(group, hook)))) next.hooks[event].push(group);
      }
    }
  } else if (kind === 'pi-goal' || kind === 'pi-lens') {
    // Enforce repo keys (pi-goal rpc.enabled, pi-lens contextInjection.enabled) and keep every other local setting
    // and unknown field.
    for (const [key, value] of Object.entries(source)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (next[key] !== undefined && (!next[key] || typeof next[key] !== 'object' || Array.isArray(next[key]))) {
          throw new Error(`${targetPath}: ${key} must be an object`);
        }
        next[key] = {...(next[key] ?? {}), ...value};
      } else next[key] = value;
    }
  } else {
    if (next.mcpServers !== undefined && (!next.mcpServers || typeof next.mcpServers !== 'object' || Array.isArray(next.mcpServers))) throw new Error(`${targetPath}: mcpServers must be an object`);
    if (!next.mcpServers) next.mcpServers = {};
    for (const [name, server] of Object.entries(source.mcpServers ?? {})) {
      if (!(name in next.mcpServers)) next.mcpServers[name] = server;
      else if (JSON.stringify(next.mcpServers[name]) !== JSON.stringify(server)) {
        console.error(`pi-dotfiles: keeping local mcpServers.${name}`);
      }
    }
  }

process.stdout.write(isDeepStrictEqual(current, next) ? currentText : `${JSON.stringify(next, null, 2)}\n`);
