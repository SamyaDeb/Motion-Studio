/** Cloud setup is opt-in; a connection request never authorizes replacing local configuration. */
export const cloudMcpConflictPolicy = 'Keep existing MCP entries, plugins, Skills and project files; local use remains available. Inspect effective names, scopes, transport, origin and duplicate tools first. Back up settings privately before edits. Replace only a same-name conflict after verifying a restorable backup, explaining the specific change and receiving explicit user consent. Never uninstall plugins or use local tools for cloud tasks. Prefer a separate profile or unused name only if cloud tools are distinguishable; if unsafe or unapproved, stop unchanged.';

// Keep the full safety boundary in desktop protocol handoffs with a strict prompt length limit.
export const compactCloudMcpConflictPolicy = 'Keep local MCP/plugins. Private backups before edits. Replace same-name conflicts only after verifying a restorable backup and explicit user consent. Never uninstall plugins or use local tools for cloud tasks. Stop if ambiguous.';

export const cloudMcpConflictPolicyZh = '默认保留所有已有 MCP 配置、插件、Skill 和工程文件，用户可以继续使用本地版 OpenMotion。先检查实际生效的名称、作用域、传输方式、端点及重复工具。仅在能明确选择云端工具时优先使用未占用的名称或独立配置。修改已有配置文件前先在本地私密位置备份。只有确认备份可恢复、说明具体变更并获得用户明确同意后，才可替换指定的同名冲突项。接入过程中不要卸载插件。无法安全隔离冲突或未获同意时，保持已有配置不变并停止云端接入，不用本地工具执行云端任务。';
