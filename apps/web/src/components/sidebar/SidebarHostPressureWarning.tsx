import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, HostPressure, HostPressureAgent } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { memo } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { useServerConfigs, useThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useForceStopThread } from "../chat/useForceStopThread";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

/** Only severe pressure earns a warning: a machine that is merely busy is working as intended. */
export const SidebarHostPressureWarning = memo(function SidebarHostPressureWarning() {
  const configs = useServerConfigs();
  const strained = [...configs].flatMap(([environmentId, config]) => {
    const pressure = config.hostPressure;
    return pressure !== undefined && severeKinds(pressure).length > 0
      ? [{ environmentId, label: config.environment.label, pressure }]
      : [];
  });
  if (strained.length === 0) return null;
  return (
    <>
      {strained.map((entry) => (
        <HostPressurePill
          key={entry.environmentId}
          environmentId={entry.environmentId}
          label={configs.size > 1 ? entry.label : null}
          pressure={entry.pressure}
        />
      ))}
    </>
  );
});

type SevereKind = "memory" | "disk" | "cpu" | "io";

/** Most actionable first: memory and disk failures end turns, overload only slows them. */
function severeKinds(pressure: HostPressure): ReadonlyArray<SevereKind> {
  return (["memory", "disk", "cpu", "io"] as const).filter((kind) => pressure[kind] === "severe");
}

function HostPressurePill(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
  readonly pressure: HostPressure;
}) {
  const gt = useGT();
  const kinds = severeKinds(props.pressure);
  const title = (kind: SevereKind) => {
    const name = props.label;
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
  // The server ranks by memory while memory is under pressure, and by CPU otherwise.
  const rankedBy = props.pressure.memory === "none" ? "cpu" : "memory";
  const pillTitle = title(kinds[0]!);
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="warning-outline"
            size="compact"
            data-host-pressure={props.environmentId}
            className="w-full shrink-0 justify-start"
          />
        }
      >
        <TriangleAlertIcon />
        <span className="min-w-0 truncate">{pillTitle}</span>
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" padding="compact">
        {kinds.map((kind, index) => (
          <div key={kind} className={index === 0 ? undefined : "mt-3"}>
            <PopoverTitle>{title(kind)}</PopoverTitle>
            <p className="mt-1 max-w-64 text-2xs text-muted-foreground">{explanation(kind)}</p>
          </div>
        ))}
        {props.pressure.heaviestAgents.length > 0 ? (
          <ul className="mt-2 flex flex-col gap-1">
            {props.pressure.heaviestAgents.map((agent, index) => (
              <HostPressureAgentRow
                key={agent.threadId ?? `${agent.agent}:${index}`}
                environmentId={props.environmentId}
                agent={agent}
                rankedBy={rankedBy}
              />
            ))}
          </ul>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}

function HostPressureAgentRow(props: {
  readonly environmentId: EnvironmentId;
  readonly agent: HostPressureAgent;
  readonly rankedBy: "memory" | "cpu";
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const threadId = props.agent.threadId;
  const threadRef = threadId === null ? null : scopeThreadRef(props.environmentId, threadId);
  const thread = useThreadShell(threadRef);
  const forceStop = useForceStopThread(props.environmentId);
  const name =
    thread?.title ??
    (threadId === null ? gt("{agent} (shared)", { agent: props.agent.agent }) : props.agent.agent);
  const usage =
    props.rankedBy === "memory" || props.agent.cpuCores === null
      ? formatBytes(props.agent.memoryBytes)
      : gt("{count, plural, one {{count} core} other {{count} cores}}", {
          count: props.agent.cpuCores,
        });
  return (
    <li className="flex min-w-0 items-center gap-2 text-xs">
      {threadRef === null ? (
        <span className="min-w-0 flex-1 truncate">{name}</span>
      ) : (
        <span className="min-w-0 flex-1 truncate">
          <InlineButton
            onClick={() =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(threadRef),
              })
            }
          >
            {name}
          </InlineButton>
        </span>
      )}
      <span className="shrink-0 text-muted-foreground tabular-nums">{usage}</span>
      {threadId !== null && forceStop.canForceStop ? (
        <InlineButton
          tone="muted"
          disabled={forceStop.stoppingThreadId === threadId}
          onClick={() => void forceStop.forceStopThread(threadId)}
        >
          {forceStop.stoppingThreadId === threadId ? <T>Force stopping...</T> : <T>Force stop</T>}
        </InlineButton>
      ) : null}
    </li>
  );
}
