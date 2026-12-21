import { evaluateTimeline } from '@leyline/engine';
import type { StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountCharacter } from '../../domain/account/account';
import type { OptimizationCandidateView } from '../../domain/analysis/types';
import {
  applyTimelineCandidateBuildsToDraft,
  buildCandidateBuild,
  buildTimelineCandidateBuilds,
  createCandidateComparisonDocument,
  createTimelinePreviewProject,
  nextUniqueLoadoutName,
  resolveActiveAccountCharacter,
} from './analysis-target-derivation';
import type { AnalysisPageSession, AnalysisTargetContext } from './damage-analysis-types';

export type { PreviewTimelineProjectState } from './damage-analysis-types';

export interface UseAnalysisCandidateActionsDeps {
  session: AnalysisPageSession;
  target: AnalysisTargetContext;
}

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}

function saveSingleActorLoadout(
  session: AnalysisPageSession,
  matched: AccountCharacter,
  pieces: readonly AccountArtifact[],
  roleLabel: string,
  rank: number,
  extraUsedNames?: ReadonlySet<string>,
): string {
  const { account, loadouts } = session.stores;
  const equipment: AccountCharacter['equipment'] = { ...matched.equipment };
  for (const piece of pieces) equipment[piece.slot] = piece.id;
  const updatedCharacter: AccountCharacter = { ...matched, equipment };
  const existingNames = new Set(
    loadouts.loadouts
      .filter(entry => entry.accountId === account.account.id && entry.characterId === matched.id)
      .map(entry => entry.name),
  );
  if (extraUsedNames) {
    for (const name of extraUsedNames) existingNames.add(name);
  }
  const finalName = nextUniqueLoadoutName(`${roleLabel} 优化第${rank}名`, existingNames);
  loadouts.save(finalName, account.account, updatedCharacter);
  return finalName;
}

function saveTeamCandidateLoadouts(
  session: AnalysisPageSession,
  target: AnalysisTargetContext,
  candidate: OptimizationCandidateView,
): void {
  const { feedback } = session.ui;
  let savedCount = 0;
  try {
    const unmatchedNames: string[] = [];
    const addedNamesByCharId = new Map<string, Set<string>>();
    for (const actorChoice of candidate.actors ?? []) {
      const timelineActor = target.project.axisProject.value?.candidate.actors.find(entry => entry.id === actorChoice.actorId);
      const matched = resolveActiveAccountCharacter(
        session.stores.account.account.characters,
        undefined,
        timelineActor?.build?.character.id,
        actorChoice.actorName,
      );
      if (!matched) {
        unmatchedNames.push(actorChoice.actorName);
        continue;
      }
      let extraNames = addedNamesByCharId.get(matched.id);
      if (!extraNames) {
        extraNames = new Set<string>();
        addedNamesByCharId.set(matched.id, extraNames);
      }
      const finalName = saveSingleActorLoadout(
        session,
        matched,
        actorChoice.pieces,
        actorChoice.actorName || matched.name,
        candidate.rank,
        extraNames,
      );
      extraNames.add(finalName);
      savedCount++;
    }
    if (savedCount === 0) {
      feedback.value = { kind: 'error', text: '当前账号角色列表中尚未添加该队伍中的任何角色，请先在账号页收录角色后再保存角色配置。' };
      return;
    }
    feedback.value = {
      kind: 'success',
      text: unmatchedNames.length > 0
        ? `已为 ${savedCount} 名队员保存角色配置（未在账号角色库找到：${unmatchedNames.join('、')}）`
        : `已为 ${savedCount} 名队员保存角色配置`,
    };
  } catch (cause) {
    const reason = errorMessage(cause, '保存角色配置失败。');
    feedback.value = { kind: 'error', text: savedCount > 0 ? `已保存 ${savedCount} 名队员配置，其余保存中断：${reason}` : reason };
  }
}

/** Candidate preview comparison, timeline/calculator writeback, and account combination/loadout saving. */
export function useAnalysisCandidateActions({ session, target }: UseAnalysisCandidateActionsDeps) {
  const { account, combinations } = session.stores;
  const { viewMode, feedback, preview } = session.ui;
  const { calc, viz } = session.services;
  const { timeline, project: proj, saved, active, role } = target;

  async function compareTimelineCandidate(candidate: OptimizationCandidateView) {
    const project = proj.axisProject.value;
    if (!project) return;
    const token = preview.nextToken();
    feedback.value = undefined;
    try {
      const nextBuilds = await buildTimelineCandidateBuilds(project, candidate, account.account.artifacts, account.account.id);
      if (!preview.isCurrentToken(token) || !nextBuilds.size) return;
      const nextProject = createTimelinePreviewProject(project, nextBuilds);
      preview.timelineProject.value = { candidate, project: nextProject, evalResult: evaluateTimeline(nextProject) };
      viz.clearMatch();
      viewMode.value = 'visualization';
      session.axis.onShowVisualization?.();
    } catch (cause) {
      if (preview.isCurrentToken(token)) feedback.value = { kind: 'error', text: errorMessage(cause, '无法加载候选对比。') };
    }
  }

  async function compareCandidate(candidate: OptimizationCandidateView) {
    if (timeline.isTimelineSource.value) {
      await compareTimelineCandidate(candidate);
      return;
    }
    const doc = active.document.value;
    const targetBuild = role.baseActor.value?.build;
    if (!doc || !targetBuild) return;
    const token = preview.nextToken();
    feedback.value = undefined;
    try {
      const nextBuild = await buildCandidateBuild(targetBuild, candidate.pieces, account.account.artifacts, account.account.id);
      if (!preview.isCurrentToken(token)) return;
      const candidateDoc = createCandidateComparisonDocument(doc, nextBuild);
      preview.candidate.value = { candidate, document: candidateDoc };
      viz.clearMatch();
      viewMode.value = 'visualization';
      session.axis.onShowVisualization?.();
      if (candidateDoc.recordId) {
        await calc.evaluate(candidateDoc, {
          onMissingPresets: () => undefined,
          onError: message => { if (preview.isCurrentToken(token)) feedback.value = { kind: 'error', text: message }; },
          onException: cause => {
            if (preview.isCurrentToken(token)) feedback.value = { kind: 'error', text: errorMessage(cause, '候选方案评估失败。') };
          },
        });
      }
    } catch (cause) {
      if (preview.isCurrentToken(token)) feedback.value = { kind: 'error', text: errorMessage(cause, '无法加载候选对比。') };
    }
  }

  async function exitPreviewComparison() {
    preview.clear();
    viz.reset();
    const savedDoc = saved.loadedSaved.value?.document;
    if (savedDoc?.recordId) {
      await calc.evaluate(savedDoc, {
        onMissingPresets: () => undefined,
        onError: message => { saved.loadError.value = message; },
        onException: cause => { saved.loadError.value = errorMessage(cause, '伤害计算未完成。'); },
      });
    } else {
      calc.invalidate();
    }
  }

  async function applyTimelineCandidate(candidate: OptimizationCandidateView) {
    const store = proj.axisStore.value;
    const project = proj.axisProject.value;
    if (!store || !project) return;
    try {
      const nextBuilds = await buildTimelineCandidateBuilds(project, candidate, account.account.artifacts, account.account.id);
      if (proj.axisProject.value?.id !== project.id) return;
      if (!nextBuilds.size) {
        feedback.value = { kind: 'error', text: '未找到可写回时间轴的角色配装。' };
        return;
      }
      store.command(draft => applyTimelineCandidateBuildsToDraft(draft, nextBuilds), { skipSpawn: true });
      preview.clear();
      viz.reset();
      feedback.value = {
        kind: 'success',
        text: nextBuilds.size > 1
          ? `已将第 ${candidate.rank} 名整队方案（${nextBuilds.size} 名队员）应用到时间轴（支持撤销）`
          : `已将第 ${candidate.rank} 名方案应用到时间轴（支持撤销）`,
      };
    } catch (cause) {
      feedback.value = { kind: 'error', text: errorMessage(cause, '应用到时间轴失败。') };
    }
  }

  async function applyCandidate(candidate: OptimizationCandidateView) {
    if (timeline.isTimelineSource.value) {
      await applyTimelineCandidate(candidate);
      return;
    }
    const snapshot = saved.liveSnapshot.value;
    const targetBuild = role.baseActor.value?.build;
    if (!targetBuild) return;
    if (!snapshot?.applyBuild) {
      feedback.value = { kind: 'error', text: '请先前往伤害计算页初始化配装后再应用方案。' };
      return;
    }
    const liveActorCharId = snapshot.document.project.candidate.actors.find(a => a.id === snapshot.document.actorId)?.build?.character.id;
    if (saved.isViewingSaved.value && liveActorCharId !== targetBuild.character.id) {
      feedback.value = { kind: 'error', text: '当前查看的已存快照与计算器角色不一致，请先同步计算器后再应用。' };
      return;
    }
    try {
      const nextBuild = await buildCandidateBuild(targetBuild, candidate.pieces, account.account.artifacts, account.account.id);
      snapshot.applyBuild(nextBuild);
      if (saved.isViewingSaved.value) saved.syncWithCalculator();
      else { preview.clear(); viz.reset(); calc.invalidate(); }
      feedback.value = { kind: 'success', text: `已将第 ${candidate.rank} 名方案应用到伤害计算器` };
    } catch (cause) {
      feedback.value = { kind: 'error', text: errorMessage(cause, '应用到伤害计算器失败。') };
    }
  }

  function saveCandidateCombination(candidate: OptimizationCandidateView, actorId?: string) {
    try {
      const actorChoice = actorId ? candidate.actors?.find(entry => entry.actorId === actorId) : undefined;
      if (actorId && !actorChoice) return;
      const items = (actorChoice ? actorChoice.pieces : candidate.pieces).filter(item => Boolean(item.real));
      const configured = timeline.isTimelineSource.value ? undefined : saved.liveSnapshot.value?.effectiveStats;
      const stats: StatKey[] = configured?.length
        ? [...configured]
        : ['critRate', 'critDamage', 'attackPercent', 'elementalMastery', 'energyRecharge'];
      const refName = actorChoice?.actorName || candidate.actors?.[0]?.actorName || role.roleName.value || role.baseActor.value?.build?.character.identity.name || '';
      const result = combinations.save(account.account, items, stats, refName);
      feedback.value = {
        kind: 'success',
        text: result.duplicate
          ? '账号组合库中已存在相同的 5 件圣遗物组合'
          : actorChoice
            ? `已保存 ${actorChoice.actorName} 第 ${candidate.rank} 名圣遗物组合到账号`
            : `已保存第 ${candidate.rank} 名圣遗物组合到账号`,
      };
    } catch (cause) {
      feedback.value = { kind: 'error', text: errorMessage(cause, '保存圣遗物组合失败。') };
    }
  }

  function saveCandidateLoadout(candidate: OptimizationCandidateView, actorId?: string) {
    if (timeline.isTimelineSource.value && !actorId && candidate.actors && candidate.actors.length > 1) {
      saveTeamCandidateLoadouts(session, target, candidate);
      return;
    }
    const targetChoice = actorId
      ? candidate.actors?.find(entry => entry.actorId === actorId)
      : (timeline.isTimelineSource.value ? candidate.actors?.[0] : undefined);
    if (actorId && !targetChoice) return;
    const timelineActor = timeline.isTimelineSource.value && targetChoice
      ? proj.axisProject.value?.candidate.actors.find(entry => entry.id === targetChoice.actorId)
      : undefined;
    const matched = timeline.isTimelineSource.value
      ? resolveActiveAccountCharacter(account.account.characters, undefined, timelineActor?.build?.character.id, targetChoice?.actorName)
      : role.accountCharacter.value;
    if (!matched) {
      feedback.value = { kind: 'error', text: '当前账号角色列表中尚未添加该角色，请先在账号页收录角色后再保存角色配置。' };
      return;
    }
    try {
      const roleLabel = targetChoice?.actorName || role.roleName.value || matched.name;
      const finalName = saveSingleActorLoadout(session, matched, targetChoice?.pieces ?? candidate.pieces, roleLabel, candidate.rank);
      feedback.value = { kind: 'success', text: `已保存为角色配置「${finalName}」` };
    } catch (cause) {
      feedback.value = { kind: 'error', text: errorMessage(cause, '保存角色配置失败。') };
    }
  }

  return { compareCandidate, exitPreviewComparison, applyCandidate, saveCandidateCombination, saveCandidateLoadout };
}
