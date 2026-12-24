import { useState } from 'react';
import type { ImportInspection, ProjectKind, ProjectSearchHit, ProjectVersionsDTO, StabilityChannel } from '../../shared/api';
import type { LauncherConfig, LockedModFile, Profile, Requirement } from '@lumen/core';
import { call, formatTime, loaderTypeLabel, modSideLabel, modSideTone, newJobId, versionTypeTone } from '../lib';
import { Badge, Spinner, useToast } from '../ui';
import { LocalImportDialog } from '../LocalImportDialog';
import { LibraryPickerDialog } from '../LibraryPickerDialog';

export function requirementProjectMatch(req: { source: string; project: string; projectId?: string }, item: { source: string; project: string; projectId?: string }): boolean {
  if (req.source !== item.source) return false;
  const candidates = new Set<string>();
  candidates.add(req.project.toLowerCase());
  if (req.projectId) candidates.add(req.projectId.toLowerCase());
  return candidates.has(item.project.toLowerCase()) || (item.projectId ? candidates.has(item.projectId.toLowerCase()) : false);
}

interface RequirementSectionProps {
  profile: Profile;
  config: LauncherConfig;
  kind: ProjectKind;
  onReload: () => Promise<void>;
}

export function RequirementSection({ profile, config, kind, onReload }: RequirementSectionProps) {
  const toast = useToast();
  const isMod = kind === 'mod';
  const title = isMod ? '模组' : '资源包';
  const requirements = isMod ? profile.mods : profile.resourcepacks;
  const lockedList: LockedModFile[] = profile.locked ? (isMod ? profile.locked.mods : profile.locked.resourcepacks) : [];
  const userLocked = lockedList.filter((m) => !m.dependencyOf);
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const [versionData, setVersionData] = useState<Record<number, { loading?: boolean; dto?: ProjectVersionsDTO; error?: string }>>({});
  const [actionBusy, setActionBusy] = useState<number | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<number | null>(null);
  const [importPreview, setImportPreview] = useState<
    | { source: 'file'; filePath: string; filename: string; inspection: ImportInspection }
    | { source: 'library'; hash: string; filename: string; inspection: ImportInspection }
    | null
  >(null);
  const [importPicking, setImportPicking] = useState(false);
  const [showLibraryPicker, setShowLibraryPicker] = useState(false);

  const findUserLock = (req: Requirement): LockedModFile | undefined =>
    userLocked.find((item) => requirementProjectMatch(req, item) && (req.mode !== 'pinned' || !req.pinnedVersionId || item.versionId === req.pinnedVersionId || true));

  const loadVersions = async (index: number, req: Requirement) => {
    setVersionData((prev) => ({ ...prev, [index]: { ...prev[index], loading: true, error: undefined } }));
    try {
      const dto = await call<ProjectVersionsDTO>('projects.versions', {
        source: req.source,
        project: req.projectId ?? req.project,
        kind,
        mcVersion: profile.minecraft,
        loader: profile.loader.type,
      });
      setVersionData((prev) => ({ ...prev, [index]: { dto, loading: false } }));
    } catch (error) {
      setVersionData((prev) => ({ ...prev, [index]: { loading: false, error: error instanceof Error ? error.message : String(error) } }));
    }
  };

  const toggleVersions = (index: number, req: Requirement) => {
    if (expandedIndex === index) {
      setExpandedIndex(null);
      return;
    }
    setExpandedIndex(index);
    if (!versionData[index]?.dto) void loadVersions(index, req);
  };

  const applyOverride = async (index: number, override: { mode: 'auto'; channel?: StabilityChannel } | { mode: 'pinned'; versionId: string; versionNumber?: string }) => {
    setActionBusy(index);
    try {
      await call<Profile>('profiles.setOverride', { profileId: profile.id, kind, index, override, jobId: newJobId() });
      toast.success(override.mode === 'pinned' ? `已手动固定版本 ${override.versionNumber ?? override.versionId}` : `已恢复自动选择（通道：${override.channel ?? 'release'}）`);
    } catch (error) {
      toast.error(error, '切换版本失败');
    } finally {
      setActionBusy(null);
      await onReload();
    }
  };

  const removeRequirement = async (index: number) => {
    setActionBusy(index);
    try {
      await call<Profile>('profiles.removeRequirement', { profileId: profile.id, kind, index, jobId: newJobId() });
      toast.info(`已移除${title}`);
      setExpandedIndex((current) => (current === index ? null : current));
      setVersionData({});
    } catch (error) {
      toast.error(error, `移除${title}失败`);
    } finally {
      setActionBusy(null);
      setConfirmRemove(null);
      await onReload();
    }
  };

  const addRequirement = async (requirement: Partial<Requirement>): Promise<void> => {
    try {
      await call<Profile>('profiles.addRequirement', { profileId: profile.id, kind, requirement, jobId: newJobId() });
      toast.success(`已添加并解析${title}`);
      setShowAdd(false);
    } catch (error) {
      toast.error(error, `添加${title}失败`);
    } finally {
      await onReload();
    }
  };

  const pickLocalImport = async () => {
    setImportPicking(true);
    try {
      const filePath = await call<string | null>('dialog.pickFile', {
        title: isMod ? '选择要导入的模组文件' : '选择要导入的资源包文件',
        filters: isMod
          ? [
              { name: '模组文件', extensions: ['jar', 'zip'] },
              { name: '所有文件', extensions: ['*'] },
            ]
          : [
              { name: '资源包文件', extensions: ['zip', 'mcpack'] },
              { name: '所有文件', extensions: ['*'] },
            ],
      });
      if (!filePath) return;
      const preview = await call<{ inspection: ImportInspection; filePath: string; filename: string }>('profiles.inspectImport', {
        id: profile.id,
        kind,
        filePath,
      });
      setImportPreview({ source: 'file', ...preview });
    } catch (error) {
      toast.error(error, '检查本地文件失败');
    } finally {
      setImportPicking(false);
    }
  };

  const chooseLibraryObject = async (hash: string) => {
    try {
      const res = await call<{ inspection: ImportInspection; filename: string; hash: string }>('profiles.inspectLibraryImport', {
        id: profile.id,
        kind,
        hash,
      });
      setShowLibraryPicker(false);
      setImportPreview({ source: 'library', hash: res.hash, filename: res.filename, inspection: res.inspection });
    } catch (error) {
      toast.error(error, '检查资源库对象失败');
    }
  };

  const confirmLocalImport = async (force: boolean) => {
    if (!importPreview) return;
    const preview = importPreview;
    try {
      if (preview.source === 'library') {
        await call<Profile>('profiles.importLibraryObject', {
          id: profile.id,
          kind,
          hash: preview.hash,
          force,
          jobId: `import-${newJobId()}`,
        });
      } else {
        await call<Profile>('profiles.importFile', {
          id: profile.id,
          kind,
          filePath: preview.filePath,
          force,
          jobId: `import-${newJobId()}`,
        });
      }
      toast.success(force ? `已强制导入「${preview.filename}」（不兼容文件）` : `已从${preview.source === 'library' ? '资源库' : '本地文件'}导入「${preview.filename}」`);
      setImportPreview(null);
    } catch (error) {
      toast.error(error, `导入${title}失败`);
    } finally {
      await onReload();
    }
  };

  const attachedDeps = new Set<string>();
  for (const req of requirements) {
    const lock = findUserLock(req);
    if (!lock) continue;
    for (const dep of lockedList) {
      if (dep.dependencyOf && dep.dependencyOf.toLowerCase() === lock.project.toLowerCase()) attachedDeps.add(dep.projectId ?? dep.project);
    }
  }
  const looseDeps = lockedList.filter((m) => m.dependencyOf && !attachedDeps.has(m.projectId ?? m.project));

  const vanillaBlocked = isMod && profile.loader.type === 'vanilla';

  return (
    <div className="card" data-testid={`req-section-${kind}`}>
      <div className="card-head">
        <div>
          <div className="card-title">
            {title}（{requirements.length}）
          </div>
          <div className="card-sub">
            {isMod
              ? '只需指定项目名即可自动选择匹配当前 MC 版本与加载器的 release 版本；解析结果中的具体版本号显示在下方，可展开手动覆盖。'
              : '资源包按 MC 版本匹配，不区分加载器；同样支持自动选择与手动覆盖。'}
          </div>
        </div>
        <div className="inline-row">
          <button className="btn btn-small btn-primary" onClick={() => setShowLibraryPicker(true)} disabled={vanillaBlocked} data-testid={`import-library-${kind}-btn`} title={vanillaBlocked ? '原版配置不能导入模组' : '从内容寻址资源库选择已保存的模组/资源包'}>
            {`从资源库导入${isMod ? '模组' : '资源包'}`}
          </button>
          <button className="btn btn-small" onClick={() => void pickLocalImport()} disabled={vanillaBlocked || importPicking} data-testid={`import-local-${kind}-btn`} title={vanillaBlocked ? '原版配置不能导入模组' : '选择本地文件：检查后加入资源库并导入当前配置'}>
            {importPicking ? '检查中…' : `从本地文件导入${isMod ? '模组' : '资源包'}`}
          </button>
          <button className="btn btn-primary btn-small" onClick={() => setShowAdd((v) => !v)} disabled={vanillaBlocked} data-testid={`add-${kind}-btn`} title={vanillaBlocked ? '原版配置不能添加模组' : undefined}>
            {showAdd ? '收起' : `+ 添加${title}`}
          </button>
        </div>
      </div>
      {vanillaBlocked ? <div className="banner banner-info">原版配置不能添加模组。请先在“游戏与加载器”中把加载器改为 Fabric / Forge / NeoForge。</div> : null}

      {showAdd && !vanillaBlocked ? <AddRequirementPanel kind={kind} profile={profile} config={config} onAdd={addRequirement} onClose={() => setShowAdd(false)} /> : null}

      {requirements.length === 0 ? (
        <div className="muted small req-empty">还没有添加{title}。</div>
      ) : (
        <div className="req-list">
          {requirements.map((req, index) => {
            const lock = findUserLock(req);
            const deps = lock ? lockedList.filter((m) => m.dependencyOf && m.dependencyOf.toLowerCase() === lock.project.toLowerCase()) : [];
            const isOpen = expandedIndex === index;
            const vd = versionData[index];
            const busy = actionBusy === index;
            return (
              <div className={`req-item ${isOpen ? 'open' : ''}`} key={`${req.source}:${req.project}:${index}`} data-testid={`req-item-${kind}-${index}`}>
                <div className="req-row">
                  <div className="req-main">
                    <div className="req-title-line">
                      <span className="req-title">{req.title ?? lock?.title ?? req.project}</span>
                      <span className="req-slug">{req.project}</span>
                      {req.source === 'curseforge' ? <Badge tone="amber">CurseForge</Badge> : null}
                      {req.source === 'local' ? <Badge tone="purple">本地导入</Badge> : null}
                      {req.source === 'local' && req.local?.allowIncompatible ? <Badge tone="red">强制导入（不兼容）</Badge> : null}
                      {lock?.forceReasons && lock.forceReasons.length > 0 ? <Badge tone="red">强制覆盖（不匹配）</Badge> : null}
                      {isMod ? <Badge tone={modSideTone(req.local?.side ?? lock?.side)}>{modSideLabel(req.local?.side ?? lock?.side)}</Badge> : null}
                    </div>
                    <div className="req-status">
                      {lock ? (
                        <>
                          <span className="req-arrow">→</span>
                          <span className="resolved-version" data-testid={`resolved-${kind}-${index}`}>
                            {lock.versionNumber}
                          </span>
                          <Badge tone={versionTypeTone(lock.versionType)}>{lock.versionType}</Badge>
                          {req.source === 'local' ? (
                            <Badge tone="purple">本地文件</Badge>
                          ) : (
                            <Badge tone={lock.mode === 'pinned' ? 'purple' : 'blue'}>{lock.mode === 'pinned' ? '手动固定' : `自动 · ${lock.channel ?? 'release'} 通道`}</Badge>
                          )}
                          <span className="req-file mono" title={lock.filename}>
                            {lock.filename}
                          </span>
                        </>
                      ) : (
                        <span className="muted">{profile.locked ? '未解析到匹配版本（见错误提示，可展开手动覆盖）' : '尚未解析'}</span>
                      )}
                    </div>
                    {req.source === 'local' && req.local?.allowIncompatible ? (
                      <div className="req-local-reasons">
                        导入时版本检查未通过，已由用户强制导入{req.local.reasons && req.local.reasons.length > 0 ? `：${req.local.reasons.join('；')}` : ''}。启动时若确实不匹配将由游戏/加载器报错。
                      </div>
                    ) : null}
                    {lock?.forceReasons && lock.forceReasons.length > 0 ? (
                      <div className="req-local-reasons" data-testid={`force-reasons-${kind}-${index}`}>
                        手动强制覆盖的不匹配版本：{lock.forceReasons.join('；')}。启动时若确实不兼容将由游戏/加载器报错。
                      </div>
                    ) : null}
                  </div>
                  <div className="req-actions">
                    {req.source === 'local' ? null : (
                      <button className="btn btn-small" onClick={() => toggleVersions(index, req)} disabled={busy} data-testid={`override-toggle-${kind}-${index}`}>
                        {isOpen ? '收起 ▴' : '手动覆盖 ▾'}
                      </button>
                    )}
                    <button className="btn btn-small btn-ghost-danger" onClick={() => setConfirmRemove(index)} disabled={busy} data-testid={`remove-${kind}-${index}`}>
                      移除
                    </button>
                  </div>
                </div>
                {deps.map((dep) => (
                  <div className="dep-row" key={`${dep.projectId ?? dep.project}:${dep.versionId}`}>
                    <span className="dep-mark">└ 必需依赖</span>
                    <span className="dep-title">{dep.title}</span>
                    <span className="req-slug">{dep.project}</span>
                    <span className="req-arrow">→</span>
                    <span className="resolved-version">{dep.versionNumber}</span>
                    <Badge tone={versionTypeTone(dep.versionType)}>{dep.versionType}</Badge>
                  </div>
                ))}
                {isOpen ? (
                  <div className="override-panel" data-testid={`override-panel-${kind}-${index}`}>
                    <div className="override-hint">
                      自动选择：优先精确匹配 <b>MC {profile.minecraft}</b>，其次接受<b>同大版本族</b>（例如配置 26.4.1 也会匹配声明支持 26.4 的版本；资源包同理），并要求加载器 <b>{loaderTypeLabel(profile.loader.type)}</b> 匹配，取发布时间最新且满足通道要求的版本。手动覆盖允许选择<b>任意版本</b>（包括游戏版本或加载器不匹配的版本）：会固定为 pinned 并在锁文件记录为强制覆盖，启动时日志/界面给出警告，若确实不兼容由游戏/加载器报错。
                    </div>
                    {vd?.loading ? <Spinner label="获取可用版本列表…" /> : null}
                    {vd?.error ? (
                      <div className="banner banner-warn">
                        无法获取版本列表：{vd.error}
                        <button className="btn btn-small" onClick={() => void loadVersions(index, req)}>
                          重试
                        </button>
                      </div>
                    ) : null}
                    {vd?.dto ? (
                      <>
                        <div className="auto-option">
                          <label className="radio-line">
                            <input
                              type="radio"
                              name={`override-${kind}-${index}`}
                              checked={req.mode === 'auto'}
                              disabled={busy}
                              onChange={() => {
                                if (req.mode !== 'auto') void applyOverride(index, { mode: 'auto', channel: req.channel ?? 'release' });
                              }}
                            />
                            <span>
                              自动选择（当前通道：<b>{req.channel ?? 'release'}</b>，最新匹配版本）
                            </span>
                          </label>
                          <div className="channel-pills">
                            {(['release', 'beta', 'alpha'] as const).map((ch) => (
                              <button
                                key={ch}
                                className={`pill ${(req.channel ?? 'release') === ch ? 'active' : ''}`}
                                disabled={busy}
                                onClick={() => {
                                  if (req.mode === 'auto' && (req.channel ?? 'release') === ch) return;
                                  void applyOverride(index, { mode: 'auto', channel: ch });
                                }}
                                title={ch === 'release' ? '只选择 release 版本' : ch === 'beta' ? '允许 release 与 beta' : '允许全部通道'}
                              >
                                {ch === 'release' ? '仅 release' : ch === 'beta' ? '含 beta' : '含 alpha'}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="version-list">
                          {vd.dto.versions.length === 0 ? <div className="muted small">该项目没有可用版本。</div> : null}
                          {vd.dto.versions.map((v) => {
                            const selected = req.mode === 'pinned' && req.pinnedVersionId === v.versionId;
                            const matchLevel = v.matchLevel ?? (v.matchesProfile ? 'exact' : 'none');
                            const loaderOk = v.loaderMatch !== false;
                            return (
                              <label key={v.versionId} className={`version-option ${selected ? 'selected' : ''} ${v.matchesProfile ? '' : 'mismatch-option'}`} data-testid={`version-option-${v.versionId}`}>
                                <input
                                  type="radio"
                                  name={`override-${kind}-${index}`}
                                  checked={selected}
                                  disabled={busy}
                                  onChange={() => void applyOverride(index, { mode: 'pinned', versionId: v.versionId, versionNumber: v.versionNumber })}
                                />
                                <div className="version-info">
                                  <div className="version-line">
                                    <span className="version-number">{v.versionNumber}</span>
                                    <Badge tone={versionTypeTone(v.versionType)}>{v.versionType}</Badge>
                                    {matchLevel === 'exact' ? (
                                      <Badge tone="green">精确匹配</Badge>
                                    ) : matchLevel === 'major' ? (
                                      <Badge tone="blue" title={`声明支持与 ${profile.minecraft} 同大版本族的版本，可自动/手动选择`}>
                                        大版本兼容
                                      </Badge>
                                    ) : (
                                      <Badge tone="amber" title="与当前 Minecraft 版本不匹配；仍可强制手动选择，启动时若不兼容由游戏/加载器报错">
                                        游戏版本不匹配（仍可强制选择）
                                      </Badge>
                                    )}
                                    {!loaderOk ? (
                                      <Badge tone="amber" title="声明的加载器与当前配置不匹配；仍可强制手动选择，启动时若不兼容由游戏/加载器报错">
                                        加载器不匹配（仍可强制选择）
                                      </Badge>
                                    ) : null}
                                  </div>
                                  <div className="version-meta">
                                    MC {v.gameVersions.slice(-4).join(', ')}
                                    {v.gameVersions.length > 4 ? ` 等 ${v.gameVersions.length} 个` : ''} · 加载器 {v.loaders.join('/') || '—'}
                                    {v.filename ? ` · ${v.filename}` : ''} · {formatTime(v.datePublished)}
                                  </div>
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
          {looseDeps.length > 0 ? (
            <div className="loose-deps">
              <div className="loose-deps-title">其它自动依赖</div>
              {looseDeps.map((dep) => (
                <div className="dep-row" key={`${dep.projectId ?? dep.project}:${dep.versionId}`}>
                  <span className="dep-mark">└ {dep.dependencyOf} 的依赖</span>
                  <span className="dep-title">{dep.title}</span>
                  <span className="req-arrow">→</span>
                  <span className="resolved-version">{dep.versionNumber}</span>
                  <Badge tone={versionTypeTone(dep.versionType)}>{dep.versionType}</Badge>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      )}

      {showLibraryPicker ? (
        <LibraryPickerDialog
          kind={kind}
          title={isMod ? '从资源库导入模组' : '从资源库导入资源包'}
          onPick={chooseLibraryObject}
          onClose={() => setShowLibraryPicker(false)}
        />
      ) : null}
      {importPreview ? (
        <LocalImportDialog
          targetLabel={`配置「${profile.name}」（MC ${profile.minecraft} · ${loaderTypeLabel(profile.loader.type)}）`}
          inspection={importPreview.inspection}
          onCancel={() => setImportPreview(null)}
          onConfirm={confirmLocalImport}
        />
      ) : null}
      {confirmRemove !== null ? (
        <div className="inline-confirm" data-testid={`confirm-remove-${kind}`}>
          <span>
            确认移除「{requirements[confirmRemove]?.title ?? requirements[confirmRemove]?.project}」？下一次启动前实例中对应的文件会被清理。
          </span>
          <button className="btn btn-small btn-danger" onClick={() => void removeRequirement(confirmRemove)} disabled={actionBusy !== null}>
            确认移除
          </button>
          <button className="btn btn-small" onClick={() => setConfirmRemove(null)}>
            取消
          </button>
        </div>
      ) : null}
    </div>
  );
}

function AddRequirementPanel({
  kind,
  profile,
  config,
  onAdd,
  onClose,
}: {
  kind: ProjectKind;
  profile: Profile;
  config: LauncherConfig;
  onAdd: (requirement: Partial<Requirement>) => Promise<void>;
  onClose: () => void;
}) {
  const toast = useToast();
  const [source, setSource] = useState<'modrinth' | 'curseforge'>('modrinth');
  const [slugInput, setSlugInput] = useState('');
  const [directChannel, setDirectChannel] = useState<StabilityChannel>('release');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ProjectSearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [addingHit, setAddingHit] = useState<string | null>(null);
  const [directBusy, setDirectBusy] = useState(false);

  const loader = profile.loader.type === 'vanilla' ? undefined : profile.loader.type;
  const cfMissingKey = source === 'curseforge' && !config.curseForgeApiKey.trim();

  const search = async () => {
    setSearching(true);
    setSearchError(null);
    try {
      const hits = await call<ProjectSearchHit[]>('projects.search', {
        query: query.trim(),
        kind,
        mcVersion: profile.minecraft,
        loader,
        source,
        limit: 12,
      });
      setResults(hits);
    } catch (error) {
      setResults(null);
      setSearchError(error instanceof Error ? error.message : String(error));
    } finally {
      setSearching(false);
    }
  };

  const directAdd = async () => {
    const project = slugInput.trim();
    if (!project) return;
    setDirectBusy(true);
    try {
      await onAdd({ source, project, mode: 'auto', channel: directChannel });
      setSlugInput('');
    } finally {
      setDirectBusy(false);
    }
  };

  const addHit = async (hit: ProjectSearchHit) => {
    setAddingHit(hit.id);
    try {
      await onAdd({ source: hit.source, project: hit.slug, projectId: hit.id, title: hit.title, mode: 'auto', channel: 'release' });
    } finally {
      setAddingHit(null);
    }
  };

  return (
    <div className="add-panel" data-testid={`add-panel-${kind}`}>
      <div className="source-tabs">
        <button className={`source-tab ${source === 'modrinth' ? 'active' : ''}`} onClick={() => { setSource('modrinth'); setResults(null); setSearchError(null); }}>
          Modrinth（优先）
        </button>
        <button className={`source-tab ${source === 'curseforge' ? 'active' : ''}`} onClick={() => { setSource('curseforge'); setResults(null); setSearchError(null); }}>
          CurseForge
        </button>
      </div>
      {cfMissingKey ? (
        <div className="banner banner-warn">
          尚未配置 CurseForge API Key，无法从 CurseForge 搜索或下载。请前往“设置”填写 x-api-key，或改用 Modrinth。
        </div>
      ) : null}

      <div className="direct-add">
        <div className="direct-add-label">只指定{kind === 'mod' ? '模组' : '资源包'}名（项目 slug），自动选择最新匹配的 release 版本：</div>
        <div className="inline-row">
          <input
            className="input grow"
            value={slugInput}
            onChange={(e) => setSlugInput(e.target.value)}
            placeholder={source === 'modrinth' ? '例如 sodium / lithium / iris' : '例如 jei（CurseForge slug 或 modId）'}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void directAdd();
            }}
            data-testid={`direct-add-input-${kind}`}
          />
          <select className="select" value={directChannel} onChange={(e) => setDirectChannel(e.target.value as StabilityChannel)} title="自动选择的版本通道">
            <option value="release">仅 release</option>
            <option value="beta">含 beta</option>
            <option value="alpha">含 alpha</option>
          </select>
          <button className="btn btn-primary" onClick={() => void directAdd()} disabled={!slugInput.trim() || directBusy || cfMissingKey} data-testid={`direct-add-submit-${kind}`}>
            {directBusy ? '解析中…' : '添加'}
          </button>
        </div>
      </div>

      <div className="divider-line">
        <span>或搜索 {source === 'modrinth' ? 'Modrinth' : 'CurseForge'} 项目</span>
      </div>
      <div className="inline-row">
        <input
          className="input grow"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={kind === 'mod' ? '搜索模组，例如：sodium / 优化 / 地图' : '搜索资源包，例如：faithful / 光影材质'}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void search();
          }}
          data-testid={`search-input-${kind}`}
        />
        <button className="btn" onClick={() => void search()} disabled={searching} data-testid={`search-submit-${kind}`}>
          {searching ? '搜索中…' : '搜索'}
        </button>
      </div>
      {searchError ? <div className="banner banner-warn">搜索失败：{searchError}</div> : null}
      {results ? (
        <div className="search-results">
          {results.length === 0 ? <div className="muted small">没有找到匹配的项目，可尝试更换关键词或来源。</div> : null}
          {results.map((hit) => (
            <div className="search-hit" key={`${hit.source}:${hit.id}`}>
              <div className="search-hit-main">
                <div className="search-hit-title">
                  {hit.title}
                  <span className="req-slug">{hit.slug}</span>
                  {hit.projectType !== kind ? <Badge tone="amber">{hit.projectType}</Badge> : null}
                  {kind === 'mod' && hit.side ? <Badge tone={modSideTone(hit.side)}>{modSideLabel(hit.side)}</Badge> : null}
                </div>
                <div className="search-hit-desc">{hit.description}</div>
                <div className="search-hit-meta">
                  {source === 'modrinth' ? `下载 ${hit.downloads?.toLocaleString() ?? '—'}` : `下载 ${hit.downloads?.toLocaleString() ?? '—'}（CurseForge）`}
                </div>
              </div>
              <button className="btn btn-small btn-primary" onClick={() => void addHit(hit)} disabled={addingHit !== null || cfMissingKey || hit.projectType !== kind} data-testid={`add-hit-${hit.slug}`}>
                {addingHit === hit.id ? '添加中…' : '添加'}
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <div className="add-panel-footer">
        <button className="btn btn-small" onClick={onClose}>
          收起
        </button>
      </div>
    </div>
  );
}
