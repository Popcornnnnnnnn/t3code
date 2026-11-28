import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, HostPressure, HostPressureAgent } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { formatBytes } from "../../lib/formatBytes";
import { useQuietThreadShell, useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";

type SevereKind = "memory" | "disk" | "cpu" | "io";

/** Most actionable first: memory and disk failures end turns, overload only slows them. */
function severeKinds(pressure: HostPressure): ReadonlyArray<SevereKind> {
  return (["memory", "disk", "cpu", "io"] as const).filter((kind) => pressure[kind] === "severe");
}

/** Only severe pressure earns a warning: a machine that is merely busy is working as intended. */
export function HostPressureBanner() {
  const configs = useServerConfigs();
  const strained = [...configs].flatMap(([environmentId, config]) => {
    const pressure = config.hostPressure;
    return pressure !== undefined && severeKinds(pressure).length > 0
      ? [{ environmentId, config, pressure }]
      : [];
  });
  if (strained.length === 0) return null;
  return (
    <View className="gap-2 px-4 pb-2">
      {strained.map(({ environmentId, config, pressure }) => (
        <HostPressureCard
          key={environmentId}
          environmentId={environmentId}
          label={configs.size > 1 ? config.environment.label : null}
          pressure={pressure}
          canForceStop={config.environment.capabilities.threadForceStop === true}
        />
      ))}
    </View>
  );
}

function HostPressureCard(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
  readonly pressure: HostPressure;
  readonly canForceStop: boolean;
}) {
  const gt = useGT();
  const kinds = severeKinds(props.pressure);
  const name = props.label;
  const title = (kind: SevereKind) => {
    switch (kind) {
      case "memory":
        return name === null ? gt("Low on memory") : gt("{name} is low on memory", { name });
      case "disk":
        return name === null
          ? gt("Almost out of disk space")
          : gt("{name} is almost out of disk space", { name });
      case "cpu":
      case "io":
        return name === null ? gt("Machine overloaded") : gt("{name} is overloaded", { name });
    }
  };
  const explanation = (kind: SevereKind) => {
    switch (kind) {
      case "memory":
        return gt(
          "The system is slowing agents down to free memory, so they may stop responding. Stopping the largest agent helps the rest.",
        );
      case "disk":
        return props.pressure.diskFreeBytes === null
          ? gt("Agents fail once the disk is full. Remove worktrees you no longer need.")
          : gt(
              "{free} left where T3 Code keeps its data and worktrees. Agents fail once it is full. Remove worktrees you no longer need.",
              { free: formatBytes(props.pressure.diskFreeBytes) },
            );
      case "cpu":
        return gt("Work waits for a free CPU most of the time, so agents and builds run slowly.");
      case "io":
        return gt("Work waits on disk reads and writes most of the time, so agents run slowly.");
    }
  };
  const rankedBy = props.pressure.memory === "none" ? "cpu" : "memory";
  return (
    <View
      accessibilityRole="summary"
      className="gap-2 rounded-2xl border border-border bg-card px-3.5 py-3"
    >
      {kinds.map((kind) => (
        <View key={kind} className="gap-1">
          <View className="flex-row items-center gap-2">
            <SymbolView
              name="exclamationmark.triangle"
              size={14}
              tintColorClassName="accent-warning-foreground"
            />
            <AppText textRole="footnote" className="min-w-0 flex-1 font-t3-medium text-foreground">
              {title(kind)}
            </AppText>
          </View>
          <AppText textRole="caption" className="text-muted-foreground">
            {explanation(kind)}
          </AppText>
        </View>
      ))}
      {props.pressure.heaviestAgents.map((agent, index) => (
        <HostPressureAgentRow
          key={agent.threadId ?? `${agent.agent}:${index}`}
          environmentId={props.environmentId}
          agent={agent}
          rankedBy={rankedBy}
          canForceStop={props.canForceStop}
        />
      ))}
    </View>
  );
}

function HostPressureAgentRow(props: {
  readonly environmentId: EnvironmentId;
  readonly agent: HostPressureAgent;
  readonly rankedBy: "memory" | "cpu";
  readonly canForceStop: boolean;
}) {
  const gt = useGT();
  const threadId = props.agent.threadId;
  const thread = useQuietThreadShell(
    threadId === null ? null : scopeThreadRef(props.environmentId, threadId),
  );
  const openThread = useOpenLinkedThread();
  const permitted = useAtomValue(
    orchestrationEnvironment.forceStopThread.permissionAtom(props.environmentId),
  );
  const forceStopThread = useAtomCommand(orchestrationEnvironment.forceStopThread, {
    reportFailure: false,
  });
  const [stopping, setStopping] = useState(false);
  const name =
    thread?.title ??
    (threadId === null ? gt("{agent} (shared)", { agent: props.agent.agent }) : props.agent.agent);
  const usage =
    props.rankedBy === "memory" || props.agent.cpuCores === null
      ? formatBytes(props.agent.memoryBytes)
      : gt("{count, plural, one {{count} core} other {{count} cores}}", {
          count: props.agent.cpuCores,
        });
  const forceStop = async (target: NonNullable<typeof threadId>) => {
    setStopping(true);
    const result = await forceStopThread({
      environmentId: props.environmentId,
      input: { threadId: target },
    });
    setStopping(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(gt("Could not force stop the agent"));
    }
  };
  return (
    <View className="flex-row items-center gap-3">
      <Pressable
        accessibilityRole={threadId === null ? undefined : "link"}
        disabled={threadId === null}
        onPress={() =>
          threadId === null
            ? undefined
            : openThread({ environmentId: props.environmentId, threadId })
        }
        className="min-w-0 flex-1 active:opacity-70"
      >
        <AppText textRole="footnote" numberOfLines={1} className="text-foreground">
          {name}
        </AppText>
      </Pressable>
      <AppText textRole="footnote" className="text-muted-foreground tabular-nums">
        {usage}
      </AppText>
      {threadId !== null && props.canForceStop && permitted ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Force stop {name}", { name })}
          disabled={stopping}
          hitSlop={8}
          onPress={() =>
            Dialog.confirm({
              title: gt("Force stop the agent?"),
              message: gt("Force stop kills {name}''s processes and ends its turn.", { name }),
              confirmText: gt("Force stop"),
              destructive: true,
              onConfirm: () => void forceStop(threadId),
            })
          }
          className={`active:opacity-70 ${stopping ? "opacity-50" : ""}`}
        >
          <AppText textRole="footnote" className="font-t3-medium text-danger-foreground">
            {stopping ? gt("Stopping...") : gt("Force stop")}
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );
}
