import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { en } from "@pi-desktop/i18n";
import { IPC, type UiMessage } from "@pi-desktop/shared";
import { Sidebar } from "../../apps/desktop/src/components/Sidebar";
import { useAppStore } from "../../apps/desktop/src/stores/app-store";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function Notice() {
  const toasts = useAppStore((state) => state.toasts);
  return <section>{toasts.map((toast) => <p key={toast.id}>{toast.message}</p>)}</section>;
}

const click = (selector: string, ctrlKey = false) => {
  const element = document.querySelector<HTMLElement>(selector);
  assert(element, `missing ${selector}`);
  flushSync(() => element.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey })));
};

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function checkSidebar(id: string) {
  const idleId = "idle-session";
  const session = (sessionId: string, title: string) => ({
    id: sessionId, title, mode: "agent" as const, permissionMode: "ask" as const,
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  });
  const sessions = [session(id, "Running"), session(idleId, "Idle")];
  const calls: string[] = [];
  const navigation: string[] = [];
  useAppStore.setState({
    page: "chat", activeSessionId: id, sessions, runningSessions: { [id]: true }, toasts: [],
    deleteSession: async (sessionId) => { calls.push(sessionId); return false; },
    selectSession: async (sessionId) => { navigation.push(sessionId); },
    newSession: async () => { navigation.push("new"); return null as never; },
  });

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const sidebar = <Sidebar onToggleSidebar={() => {}} sidebarToggleShortcut="" sidebarWidth={280}
    onWidthChange={() => {}} onWidthCommit={() => {}} onResizeCollapse={() => {}} />;
  try {
    flushSync(() => root.render(sidebar));
    const menu = `[data-sidebar-session-row="${id}"] [data-action="session-menu"]`;
    click(menu);
    click('[data-action="delete-session"]');
    click('[data-action="delete-session"]');
    await frame();
    assert(calls.length === 0 && navigation.length === 0, "running row must not delete or navigate");
    assert(useAppStore.getState().toasts.some((toast) => toast.message === en.nav.deleteRunningSessionBlocked), `running row must warn: ${JSON.stringify(useAppStore.getState().toasts)}`);

    useAppStore.setState({ runningSessions: {}, toasts: [] });
    click(menu);
    click('[data-action="delete-session"]');
    click('[data-action="delete-session"]');
    await frame();
    assert(calls.length === 1 && calls[0] === id, "row must attempt the raced deletion");
    assert(navigation.length === 0 && useAppStore.getState().activeSessionId === id, "refused row delete must not navigate");
  } finally {
    root.unmount();
    host.remove();
  }

  let finishDelete: ((deleted: boolean) => void) | undefined;
  calls.length = 0;
  useAppStore.setState({
    sessions, runningSessions: {}, activeSessionId: idleId,
    deleteSession: (sessionId) => {
      calls.push(sessionId);
      return new Promise<boolean>((resolve) => { finishDelete = resolve; });
    },
  });
  const progressHost = document.createElement("div");
  document.body.append(progressHost);
  const progressRoot = createRoot(progressHost);
  try {
    flushSync(() => progressRoot.render(sidebar));
    const menu = `[data-sidebar-session-row="${id}"] [data-action="session-menu"]`;
    click(menu);
    click('[data-action="delete-session"]');
    click('[data-action="delete-session"]');
    await frame();
    const row = document.querySelector<HTMLElement>(`[data-sidebar-session-row="${id}"]`);
    assert(row?.textContent?.includes("Deleting Running"), "row must show pending deletion");
    assert(row.querySelector('[data-action="session-menu"]')?.getAttribute("aria-disabled") === "true", "pending row menu must be unavailable");
    click(menu);
    assert(calls.length === 1, "pending deletion must not start twice");
    assert(finishDelete, "delete promise must be pending");
    finishDelete(false);
    await frame();
    assert(row?.textContent?.includes("Running") && !row.textContent?.includes("Deleting"), "refused row must recover its title");
    assert(row.querySelector('[data-action="session-menu"]')?.getAttribute("aria-disabled") === "false", "refused row menu must be available again");
  } finally {
    progressRoot.unmount();
    progressHost.remove();
  }

  calls.length = 0;
  navigation.length = 0;
  useAppStore.setState({
    sessions, activeSessionId: id, runningSessions: { [id]: true }, toasts: [],
    deleteSession: async (sessionId) => {
      calls.push(sessionId);
      if (sessionId === idleId) {
        useAppStore.setState({ sessions: [sessions[0]] });
        return true;
      }
      return false;
    },
  });
  const batchHost = document.createElement("div");
  document.body.append(batchHost);
  const batchRoot = createRoot(batchHost);
  try {
    flushSync(() => batchRoot.render(sidebar));
    click(`[data-sidebar-session-row="${id}"] .thread-item-main`, true);
    click(`[data-sidebar-session-row="${idleId}"] .thread-item-main`, true);
    click(`[data-sidebar-session-row="${id}"] [data-action="session-menu"]`);
    click('[data-action="batch-delete"]');
    click('[data-action="batch-delete"]');
    await frame();
    assert(calls.length === 1 && calls[0] === idleId, "batch must delete only the idle session");
    assert(navigation.length === 0 && useAppStore.getState().activeSessionId === id, "batch must keep the active running session");
    assert(document.querySelector(`[data-sidebar-session-row="${id}"].selected`), "batch must retain refused selection");
    assert(!document.querySelector(`[data-sidebar-session-row="${idleId}"]`), "batch must remove the deleted row");
  } finally {
    batchRoot.unmount();
    batchHost.remove();
  }
}

Object.assign(globalThis, {
  maintenanceProbe: async () => {
    await i18n.use(initReactI18next).init({ lng: "en", resources: { en: { translation: en } } });
    const id = "running-session";
    const message: UiMessage = {
      id: "saved-message",
      role: "user",
      content: "keep this transcript",
      createdAt: "2026-01-01T00:00:00Z",
    };
    useAppStore.setState({
      activeSessionId: id,
      sessions: [{ id, title: "Running", mode: "agent", permissionMode: "ask", createdAt: message.createdAt, updatedAt: message.createdAt }],
      messages: [message],
      toasts: [],
    });
    window.piDesktop = {
      platform: "win32",
      channels: IPC,
      on: () => () => {},
      invoke: async <T,>(channel: string, sessionId: unknown) => {
        assert(channel === IPC.invoke.sessionDelete && sessionId === id, "unexpected bridge call");
        return { ok: false, error: { code: "AGENT_BUSY", message: "Cannot delete a running session" } } as T;
      },
    };

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      flushSync(() => root.render(<Notice />));
      const deleted = await useAppStore.getState().deleteSession(id);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const state = useAppStore.getState();
      assert(deleted === false, "busy delete must return false");
      assert(state.activeSessionId === id && state.sessions.some((session) => session.id === id), "session must remain selected and listed");
      assert(state.messages[0]?.content === message.content, "transcript must remain in the renderer");
      assert(host.textContent?.includes(en.nav.deleteRunningSessionBlocked), "localized warning must render");
      await checkSidebar(id);
      return { ok: true };
    } finally {
      root.unmount();
      host.remove();
    }
  },
});
