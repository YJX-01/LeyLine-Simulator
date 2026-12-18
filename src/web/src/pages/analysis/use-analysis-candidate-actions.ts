import type { ComputedRef, Ref, ShallowRef } from 'vue';
import { evaluateTimeline } from '@leyline/engine';
import type { Build, DamageCalculatorDocument, EvaluationResult, Project, StatKey } from '@leyline/schema';
import type { useCalculatorEvaluation } from '../../composables/use-calculator-evaluation';
import type { AccountArtifact, AccountCharacter } from '../../domain/account/account';
import type { OptimizationCandidateView } from '../../domain/analysis/types';
import type { useAccountStore } from '../../stores/account';
import type { useArtifactCombinationsStore } from '../../stores/artifact-combinations';
import type { useAxisWorkspaceStore } from '../../stores/axis-workspace';
import type { CalculatorSessionSnapshot } from '../../stores/calculator-session';
import type { useCharacterLoadoutsStore } from '../../stores/character-loadouts';
import {
  applyTimelineCandidateBuildsToDraft,
  buildCandidateBuild,
  buildTimelineCandidateBuilds,
  createCandidateComparisonDocument,
  createTimelinePreviewProject,
  nextUniqueLoadoutName,
  resolveActiveAccountCharacter,
} from './damage-analysis-helpers';
import type { ActionFeedback, AnalysisViewMode, PreviewCandidateState } from './use-damage-analysis-page';

export interface PreviewTimelineProjectState {
  candidate: OptimizationCandidateView;
  project: Project;
  evalResult: EvaluationResult;
}

export interface UseAnalysisCandidateActionsDeps {
  account: ReturnType<typeof useAccountStore>;
  artifactCombinations: ReturnType<typeof useArtifactCombinationsStore>;
  characterLoadouts: ReturnType<typeof useCharacterLoadoutsStore>;
  isTimelineSource: ComputedRef<boolean>;
  isViewingSaved: ComputedRef<boolean>;
  axisStore: ComputedRef<ReturnType<typeof useAxisWorkspaceStore> | undefined>;
  axisProject: ComputedRef<Project | undefined>;
  activeDocument: ComputedRef<DamageCalculatorDocument | undefined>;
  liveSnapshot: ComputedRef<CalculatorSessionSnapshot | undefined>;
  loadedSaved: ShallowRef<{ id: string; document: DamageCalculatorDocument } | undefined>;
  baseActor: ComputedRef<{ id: string; build?: Build } | undefined>;
  activeAccountCharacter: ComputedRef<AccountCharacter | undefined>;
  activeRoleName: ComputedRef<string | undefined>;
  viewMode: Ref<AnalysisViewMode>;
  previewCandidate: ShallowRef<PreviewCandidateState | undefined>;
  previewTimelineProject: ShallowRef<PreviewTimelineProjectState | undefined>;
  actionFeedback: Ref<ActionFeedback | undefined>;
  loadError: Ref<string>;
  nextPreviewToken: () => number;
  isCurrentPreviewToken: (token: number) => boolean;
  clearPreview: () => void;
  clearVisualizationMatch: () => void;
  resetVisualization: () => void;
  invalidateCalculator: () => void;
  evaluateCalculator: ReturnType<typeof useCalculatorEvaluation>['evaluate'];
  syncWithCalculator: () => void;
  onShowVisualization?: () => void;
}

/** Candidate preview comparison, timeline/calculator writeback, and account combination/loadout saving. */
export function useAnalysisCandidateActions(deps: UseAnalysisCandidateActionsDeps) {
  async function compareCandidate(candidate: OptimizationCandidateView) {
    if (deps.isTimelineSource.value) {
      const project = deps.axisProject.value;
      if (!project) return;
      const token = deps.nextPreviewToken();
      deps.actionFeedback.value = undefined;
      try {
        const nextBuilds = await buildTimelineCandidateBuilds(
          project,
          candidate,
          deps.account.account.artifacts,
          deps.account.account.id,
        );
        if (!deps.isCurrentPreviewToken(token) || !nextBuilds.size) return;
        const nextProject = createTimelinePreviewProject(project, nextBuilds);
        const evalResult = evaluateTimeline(nextProject);
        deps.previewTimelineProject.value = { candidate, project: nextProject, evalResult };
        deps.clearVisualizationMatch();
        deps.viewMode.value = 'visualization';
        deps.onShowVisualization?.();
      } catch (cause) {
        if (deps.isCurrentPreviewToken(token)) {
          deps.actionFeedback.value = {
            kind: 'error',
            text: cause instanceof Error ? cause.message : '无法加载候选对比。',
          };
        }
      }
      return;
    }

    const doc = deps.activeDocument.value;
    const targetBuild = deps.baseActor.value?.build;
    if (!doc || !targetBuild) return;
    const token = deps.nextPreviewToken();
    deps.actionFeedback.value = undefined;
    try {
      const nextBuild = await buildCandidateBuild(
        targetBuild,
        candidate.pieces,
        deps.account.account.artifacts,
        deps.account.account.id,
      );
      if (!deps.isCurrentPreviewToken(token)) return;
      const candidateDoc = createCandidateComparisonDocument(doc, nextBuild);
      deps.previewCandidate.value = { candidate, document: candidateDoc };
      deps.clearVisualizationMatch();
      deps.viewMode.value = 'visualization';
      deps.onShowVisualization?.();
      if (candidateDoc.recordId) {
        await deps.evaluateCalculator(candidateDoc, {
          onMissingPresets: () => undefined,
          onError: message => {
            if (deps.isCurrentPreviewToken(token)) {
              deps.actionFeedback.value = { kind: 'error', text: message };
            }
          },
          onException: cause => {
            if (deps.isCurrentPreviewToken(token)) {
              deps.actionFeedback.value = {
                kind: 'error',
                text: cause instanceof Error ? cause.message : '候选方案评估失败。',
              };
            }
          },
        });
      }
    } catch (cause) {
      if (deps.isCurrentPreviewToken(token)) {
        deps.actionFeedback.value = {
          kind: 'error',
          text: cause instanceof Error ? cause.message : '无法加载候选对比。',
        };
      }
    }
  }

  async function exitPreviewComparison() {
    deps.clearPreview();
    deps.resetVisualization();
    const savedDoc = deps.loadedSaved.value?.document;
    if (savedDoc?.recordId) {
      await deps.evaluateCalculator(savedDoc, {
        onMissingPresets: () => undefined,
        onError: message => { deps.loadError.value = message; },
        onException: cause => {
          deps.loadError.value = cause instanceof Error ? cause.message : '伤害计算未完成。';
        },
      });
    } else {
      deps.invalidateCalculator();
    }
  }

  async function applyCandidate(candidate: OptimizationCandidateView) {
    if (deps.isTimelineSource.value) {
      const store = deps.axisStore.value;
      const project = deps.axisProject.value;
      if (!store || !project) return;
      try {
        const nextBuilds = await buildTimelineCandidateBuilds(
          project,
          candidate,
          deps.account.account.artifacts,
          deps.account.account.id,
        );
        if (deps.axisProject.value?.id !== project.id) return;
        if (!nextBuilds.size) {
          deps.actionFeedback.value = { kind: 'error', text: '未找到可写回时间轴的角色配装。' };
          return;
        }
        store.command(draft => applyTimelineCandidateBuildsToDraft(draft, nextBuilds), { skipSpawn: true });
        deps.clearPreview();
        deps.resetVisualization();
        deps.actionFeedback.value = {
          kind: 'success',
          text: nextBuilds.size > 1
            ? `已将第 ${candidate.rank} 名整队方案（${nextBuilds.size} 名队员）应用到时间轴（支持撤销）`
            : `已将第 ${candidate.rank} 名方案应用到时间轴（支持撤销）`,
        };
      } catch (cause) {
        deps.actionFeedback.value = {
          kind: 'error',
          text: cause instanceof Error ? cause.message : '应用到时间轴失败。',
        };
      }
      return;
    }

    const snapshot = deps.liveSnapshot.value;
    const targetBuild = deps.baseActor.value?.build;
    if (!targetBuild) return;
    if (!snapshot?.applyBuild) {
      deps.actionFeedback.value = { kind: 'error', text: '请先前往伤害计算页初始化配装后再应用方案。' };
      return;
    }
    const liveActorCharId = snapshot.document.project.candidate.actors.find(
      a => a.id === snapshot.document.actorId,
    )?.build?.character.id;
    if (deps.isViewingSaved.value && liveActorCharId !== targetBuild.character.id) {
      deps.actionFeedback.value = {
        kind: 'error',
        text: '当前查看的已存快照与计算器角色不一致，请先同步计算器后再应用。',
      };
      return;
    }
    try {
      const nextBuild = await buildCandidateBuild(
        targetBuild,
        candidate.pieces,
        deps.account.account.artifacts,
        deps.account.account.id,
      );
      snapshot.applyBuild(nextBuild);
      if (deps.isViewingSaved.value) {
        deps.syncWithCalculator();
      } else {
        deps.clearPreview();
        deps.resetVisualization();
        deps.invalidateCalculator();
      }
      deps.actionFeedback.value = { kind: 'success', text: `已将第 ${candidate.rank} 名方案应用到伤害计算器` };
    } catch (cause) {
      deps.actionFeedback.value = {
        kind: 'error',
        text: cause instanceof Error ? cause.message : '应用到伤害计算器失败。',
      };
    }
  }

  function saveCandidateCombination(candidate: OptimizationCandidateView, actorId?: string) {
    try {
      const actorChoice = actorId
        ? candidate.actors?.find(entry => entry.actorId === actorId)
        : undefined;
      if (actorId && !actorChoice) return;
      const rawPieces = actorChoice ? actorChoice.pieces : candidate.pieces;
      const items = rawPieces.filter(item => Boolean(item.real));
      const configured = deps.isTimelineSource.value ? undefined : deps.liveSnapshot.value?.effectiveStats;
      const stats: StatKey[] = configured?.length
        ? [...configured]
        : ['critRate', 'critDamage', 'attackPercent', 'elementalMastery', 'energyRecharge'];
      const refName = actorChoice?.actorName
        || candidate.actors?.[0]?.actorName
        || deps.activeRoleName.value
        || deps.baseActor.value?.build?.character.identity.name
        || '';
      const saved = deps.artifactCombinations.save(deps.account.account, items, stats, refName);
      deps.actionFeedback.value = {
        kind: 'success',
        text: saved.duplicate
          ? '账号组合库中已存在相同的 5 件圣遗物组合'
          : actorChoice
            ? `已保存 ${actorChoice.actorName} 第 ${candidate.rank} 名圣遗物组合到账号`
            : `已保存第 ${candidate.rank} 名圣遗物组合到账号`,
      };
    } catch (cause) {
      deps.actionFeedback.value = {
        kind: 'error',
        text: cause instanceof Error ? cause.message : '保存圣遗物组合失败。',
      };
    }
  }

  function saveSingleActorLoadout(
    matched: AccountCharacter,
    pieces: readonly AccountArtifact[],
    roleLabel: string,
    rank: number,
    extraUsedNames?: ReadonlySet<string>,
  ): string {
    const equipment: AccountCharacter['equipment'] = { ...matched.equipment };
    for (const piece of pieces) {
      equipment[piece.slot] = piece.id;
    }
    const updatedCharacter: AccountCharacter = { ...matched, equipment };
    const existingNames = new Set(
      deps.characterLoadouts.loadouts
        .filter(entry => entry.accountId === deps.account.account.id && entry.characterId === matched.id)
        .map(entry => entry.name),
    );
    if (extraUsedNames) {
      for (const name of extraUsedNames) existingNames.add(name);
    }
    const finalName = nextUniqueLoadoutName(`${roleLabel} 优化第${rank}名`, existingNames);
    deps.characterLoadouts.save(finalName, deps.account.account, updatedCharacter);
    return finalName;
  }

  function saveCandidateLoadout(candidate: OptimizationCandidateView, actorId?: string) {
    if (deps.isTimelineSource.value && !actorId && candidate.actors && candidate.actors.length > 1) {
      let savedCount = 0;
      try {
        const unmatchedNames: string[] = [];
        const addedNamesByCharId = new Map<string, Set<string>>();
        for (const actorChoice of candidate.actors) {
          const timelineActorEntry = deps.axisProject.value?.candidate.actors.find(
            entry => entry.id === actorChoice.actorId,
          );
          const matched = resolveActiveAccountCharacter(
            deps.account.account.characters,
            undefined,
            timelineActorEntry?.build?.character.id,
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
          deps.actionFeedback.value = {
            kind: 'error',
            text: '当前账号角色列表中尚未添加该队伍中的任何角色，请先在账号页收录角色后再保存角色配置。',
          };
          return;
        }
        deps.actionFeedback.value = {
          kind: 'success',
          text: unmatchedNames.length > 0
            ? `已为 ${savedCount} 名队员保存角色配置（未在账号角色库找到：${unmatchedNames.join('、')}）`
            : `已为 ${savedCount} 名队员保存角色配置`,
        };
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : '保存角色配置失败。';
        deps.actionFeedback.value = {
          kind: 'error',
          text: savedCount > 0 ? `已保存 ${savedCount} 名队员配置，其余保存中断：${reason}` : reason,
        };
      }
      return;
    }

    const targetActorChoice = actorId
      ? candidate.actors?.find(entry => entry.actorId === actorId)
      : (deps.isTimelineSource.value ? candidate.actors?.[0] : undefined);
    if (actorId && !targetActorChoice) return;
    const timelineActorEntry = deps.isTimelineSource.value && targetActorChoice
      ? deps.axisProject.value?.candidate.actors.find(entry => entry.id === targetActorChoice.actorId)
      : undefined;
    const matched = deps.isTimelineSource.value
      ? resolveActiveAccountCharacter(
          deps.account.account.characters,
          undefined,
          timelineActorEntry?.build?.character.id,
          targetActorChoice?.actorName,
        )
      : deps.activeAccountCharacter.value;
    if (!matched) {
      deps.actionFeedback.value = {
        kind: 'error',
        text: '当前账号角色列表中尚未添加该角色，请先在账号页收录角色后再保存角色配置。',
      };
      return;
    }
    try {
      const roleLabel = targetActorChoice?.actorName || deps.activeRoleName.value || matched.name;
      const finalName = saveSingleActorLoadout(
        matched,
        targetActorChoice?.pieces ?? candidate.pieces,
        roleLabel,
        candidate.rank,
      );
      deps.actionFeedback.value = { kind: 'success', text: `已保存为角色配置「${finalName}」` };
    } catch (cause) {
      deps.actionFeedback.value = {
        kind: 'error',
        text: cause instanceof Error ? cause.message : '保存角色配置失败。',
      };
    }
  }

  return {
    compareCandidate,
    exitPreviewComparison,
    applyCandidate,
    saveCandidateCombination,
    saveCandidateLoadout,
  };
}
