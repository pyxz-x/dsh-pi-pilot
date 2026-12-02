import { createRoleSession, resolveModel } from "/home/ubuntu/xz/AI/dsh-studio/server/kernel.mjs";
import { getRole } from "/home/ubuntu/xz/AI/dsh-studio/server/roles.mjs";
// 只验工具是否真的注册且启用（不真派单）
const fakeStudio = { dispatch: async () => ({ ok: true, text: "stub" }) };
for (const id of ["pm", "architect", "frontend", "guide"]) {
  const role = getRole(id);
  const { session } = await createRoleSession({
    cwd: process.env.HOME + "/probe-ws", role,
    model: await resolveModel(),
    dispatch: { studio: fakeStudio, depth: 0 },
  });
  const names = session.getActiveToolNames?.() ?? [];
  console.log(`${id.padEnd(10)} canDispatch=${String(role.canDispatch).padEnd(5)} 工具: ${names.join(",")}`);
  console.log(`           → dispatch 可用: ${names.includes("dispatch")}`);
  session.dispose?.();
}
