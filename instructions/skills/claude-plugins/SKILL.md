---
name: claude-plugins
description: How Claude Code plugins and marketplaces are installed and shared across machines through pi-dotfiles. Load before installing, enabling or removing a plugin or marketplace.
---

# Claude Code plugins

Claude Code plugins are shared across machines through pi-dotfiles: `claude/settings.json` lists `extraKnownMarketplaces` and `enabledPlugins`, merged into `~/.claude/settings.json` by `chezmoi apply`. When I ask you to install a plugin or marketplace, install it, then add its marketplace and `enabledPlugins` entry to `claude/settings.json` in chezmoi's source directory and show me the change. Do not commit or push without my approval. Plugins run code: review one before installing it.
