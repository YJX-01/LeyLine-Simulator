import type { Ref, ShallowRef } from 'vue';
import { evaluateTimeline } from '@leyline/engine';
import type { DamageCalculatorDocument, EvaluationResult, Project } from '@leyline/schema';
import type { useAnalysisTargetContext } from '../../entities/project/analysis/use-analysis-target-context';
import { useArtifactWriteback } from '../../entities/project/analysis/use-artifact-writeback';
import {
  buildCandidateBuild,
  buildTimelineCandidateBuilds,
  createCandidateComparisonDocument,
  createTimelinePreviewProject,
  resolveActiveAccountCharacter,
} from '../../entities/project/analysis/target-derivation';
import type { OptimizationCandidateView } from './types';

export type AnalysisViewMode = 'visualization' | 'optimizer';

export interface PreviewCandidateState {
  candidate: OptimizationCandidateView;
  document: DamageCalculatorDocument;
}

export interface PreviewTimelineProjectState {
  candidate: OptimizationCandidateView;
  project: Project;
  evalResult: EvaluationResult;
}

export interface ActionFeedback {
  kind: 'success' | 'error';
  text: string;
}

type AnalysisTargetState = ReturnType<typeof useAnalysisTargetContext>;

interface CandidateActionsInput {
  target: AnalysisTargetState;
  viewMode: Ref<AnalysisViewMode>;
  feedback: Ref<ActionFeedback | undefined>;
  preview: {
    candidate: ShallowRef<PreviewCandidateState | undefined>;
    timelineProject: ShallowRef<PreviewTimelineProjectState | undefined>;
    clear: () => void;
    nextToken: () => number;
    isCurrentToken: (token: number) => boolean;
  };
  viz: {
    clearMatch: () => void;
    reset: () => void;
  };
  onShowVisualization?: () => void;
}

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}

function saveTeamCandidateLoadouts(
  target: AnalysisTargetState,
  feedback: Ref<ActionFeedback | undefined>,
  candidate: OptimizationCandidateView,
  writeback: ReturnType<typeof useArtifactWriteback>,
): void {
  let savedCount = 0;
  try {
    const unmatchedNames: string[] = [];
    const addedNamesByCharId = new Map<string, Set<string>>();
    for (const actorChoice of candidate.actors ?? []) {
      const timelineActor = target.axisProject.value?.candidate.actors.find(entry => entry.id === actorChoice.actorId);
      const matched = resolveActiveAccountCharacter(
        target.account.account.characters,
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
      const finalName = writeback.saveLoadout({
        character: matched,
        pieces: actorChoice.pieces,
        baseName: `${actorChoice.actorName || matched.name} 优化第${candidate.rank}名`,
        extraUsedNames: extraNames,
      });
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
export function useAnalysisCandidateActions(input: CandidateActionsInput) {
  const { target, viewMode, feedback, preview, viz, onShowVisualization } = input;
  const { account, calculatorSession, calc } = target;
  const writeback = useArtifactWriteback({ account, calculatorSession });

  async function compareTimelineCandidate(candidate: OptimizationCandidateView) {
    const project = target.axisProject.value;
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
      onShowVisualization?.();
    } catch (cause) {
      if (preview.isCurrentToken(token)) feedback.value = { kind: 'error', text: errorMessage(cause, '无法加载候选对比。') };
    }
  }

  async function compareCandidate(candidate: OptimizationCandidateView) {
    if (target.isTimelineSource.value) {
      await compareTimelineCandidate(candidate);
      return;
    }
    const doc = target.activeDocument.value;
    const targetBuild = target.baseActor.value?.build;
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
      onShowVisualization?.();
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
    const savedDoc = target.loadedSaved.value?.document;
    if (savedDoc?.recordId) {
      await calc.evaluate(savedDoc, {
        onMissingPresets: () => undefined,
        onError: message => { target.loadError.value = message; },
        onException: cause => { target.loadError.value = errorMessage(cause, '伤害计算未完成。'); },
      });
    } else {
      calc.invalidate();
    }
  }

  async function applyTimelineCandidate(candidate: OptimizationCandidateView) {
    const store = target.axisStore.value;
    const project = target.axisProject.value;
    if (!store || !project) return;
    try {
      const nextBuilds = await buildTimelineCandidateBuilds(project, candidate, account.account.artifacts, account.account.id);
      if (target.axisProject.value?.id !== project.id) return;
      if (!nextBuilds.size) {
        feedback.value = { kind: 'error', text: '未找到可写回时间轴的角色配装。' };
        return;
      }
      writeback.applyBuildsToTimeline(store, nextBuilds);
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
    if (target.isTimelineSource.value) {
      await applyTimelineCandidate(candidate);
      return;
    }
    const snapshot = target.liveSnapshot.value;
    const targetBuild = target.baseActor.value?.build;
    if (!targetBuild) return;
    if (!snapshot) {
      feedback.value = { kind: 'error', text: '请先前往伤害计算页初始化配装后再应用方案。' };
      return;
    }
    const liveActorCharId = snapshot.document.project.candidate.actors.find(a => a.id === snapshot.document.actorId)?.build?.character.id;
    if (target.isViewingSaved.value && liveActorCharId !== targetBuild.character.id) {
      feedback.value = { kind: 'error', text: '当前查看的已存快照与计算器角色不一致，请先同步计算器后再应用。' };
      return;
    }
    try {
      const nextBuild = await buildCandidateBuild(targetBuild, candidate.pieces, account.account.artifacts, account.account.id);
      if (
        account.account.id !== target.ownerAccountId
        || !target.liveSnapshot.value
        || target.liveSnapshot.value.accountId !== snapshot.accountId
        || target.liveSnapshot.value.document !== snapshot.document
      ) return;
      calculatorSession.requestApplyBuild(target.ownerAccountId, nextBuild);
      if (target.isViewingSaved.value) {
        target.syncWithCalculator();
      } else {
        preview.clear();
        viz.reset();
        calc.invalidate();
      }
      feedback.value = { kind: 'success', text: `已将第 ${candidate.rank} 名方案应用到伤害计算器` };
    } catch (cause) {
      feedback.value = { kind: 'error', text: errorMessage(cause, '应用到伤害计算器失败。') };
    }
  }

  function saveCandidateCombination(candidate: OptimizationCandidateView, actorId?: string) {
    try {
      const actorChoice = actorId ? candidate.actors?.find(entry => entry.actorId === actorId) : undefined;
      if (actorId && !actorChoice) return;
      const configured = target.isTimelineSource.value ? undefined : target.liveSnapshot.value?.effectiveStats;
      const refName = actorChoice?.actorName
        || candidate.actors?.[0]?.actorName
        || target.activeRoleName.value
        || target.baseActor.value?.build?.character.identity.name
        || '';
      const result = writeback.saveCombination({
        items: actorChoice ? actorChoice.pieces : candidate.pieces,
        effectiveStats: configured ?? [],
        referenceName: refName,
      });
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
    if (target.isTimelineSource.value && !actorId && candidate.actors && candidate.actors.length > 1) {
      saveTeamCandidateLoadouts(target, feedback, candidate, writeback);
      return;
    }
    const targetChoice = actorId
      ? candidate.actors?.find(entry => entry.actorId === actorId)
      : (target.isTimelineSource.value ? candidate.actors?.[0] : undefined);
    if (actorId && !targetChoice) return;
    const timelineActor = target.isTimelineSource.value && targetChoice
      ? target.axisProject.value?.candidate.actors.find(entry => entry.id === targetChoice.actorId)
      : undefined;
    const matched = target.isTimelineSource.value
      ? resolveActiveAccountCharacter(account.account.characters, undefined, timelineActor?.build?.character.id, targetChoice?.actorName)
      : target.activeAccountCharacter.value;
    if (!matched) {
      feedback.value = { kind: 'error', text: '当前账号角色列表中尚未添加该角色，请先在账号页收录角色后再保存角色配置。' };
      return;
    }
    try {
      const roleLabel = targetChoice?.actorName || target.activeRoleName.value || matched.name;
      const finalName = writeback.saveLoadout({
        character: matched,
        pieces: targetChoice?.pieces ?? candidate.pieces,
        baseName: `${roleLabel} 优化第${candidate.rank}名`,
      });
      feedback.value = { kind: 'success', text: `已保存为角色配置「${finalName}」` };
    } catch (cause) {
      feedback.value = { kind: 'error', text: errorMessage(cause, '保存角色配置失败。') };
    }
  }

  return { compareCandidate, exitPreviewComparison, applyCandidate, saveCandidateCombination, saveCandidateLoadout };
}
