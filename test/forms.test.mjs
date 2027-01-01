import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");

function fleet(props = {}) {
  const hooks = [];
  let index, client;
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useEffect() {},
    useId: () => "test",
    useRef(current) { return hooks[index++] ??= { current }; },
    useState(initial) {
      const id = index++;
      if (!(id in hooks)) hooks[id] = typeof initial === "function" ? initial() : initial;
      return [hooks[id], (value) => { hooks[id] = value; }];
    },
  };
  const load = ({ factory }) => { client = factory(() => react); };
  runInNewContext(source, { window: { __ModuleLoader__: { load } } });
  function find(predicate) {
    index = 0;
    const stack = [client.FleetTab(props)];
    while (stack.length) {
      const node = stack.pop();
      if (Array.isArray(node)) stack.push(...node);
      else if (node?.children) {
        if (predicate(node)) return node.props;
        stack.push(...node.children, node.props?.actions);
      }
    }
    assert.fail(String(predicate));
  }
  const button = (text) => find((node) => node.props?.onClick && node.children.includes(text));
  const field = (label) => find((node) => node.props?.label === label);
  return { button, field, find, fill: (label, value) => field(label).onChange({ target: { value } }) };
}

const state = { keyGroup: "pro", sites: [
  { id: "a", name: "A", protocol: "newapi", expired: true },
  { id: "b", name: "B", protocol: "newapi", loggedIn: true, groups: [{ id: "pro" }] },
] };

test("inline login keeps the target, Enter handler, cancel focus and field isolation", () => {
  let focused = false;
  const calls = [];
  const { button, field, fill } = fleet({ state, onFleetLogin: (data) => calls.push({ ...data }) && false });
  button("重新登录").onClick({ currentTarget: { focus() { focused = true; } } });
  assert.equal(button("收起")["aria-controls"], "test-a-action");
  assert.equal(button("登录并同步账户").disabled, true);
  fill("用户名或邮箱", " demo ");
  fill("密码", " test ");
  assert.equal(field("密码").type, "password");
  assert.equal(button("登录并同步账户").disabled, false);
  field("密码").onKeyDown({ key: "Enter", preventDefault() {} });
  assert.deepEqual(calls, [{ siteId: "a", username: "demo", password: " test " }]);
  button("取消").onClick();
  assert.equal(focused, true);
  button("添加站点").onClick();
  assert.equal(field("密码").value, "");
  assert.equal(button("登录并添加站点").disabled, true);
});

test("import mode selects an eligible site and resets on cancel; new keys keep their group", async () => {
  const calls = [];
  const { button, field, fill, find } = fleet({ state, onCreateKey: (data) => { calls.push({ ...data }); } });
  button("导入密钥").onClick();
  fill("API 密钥", "fixture");
  assert.equal(button("验证并识别分组").disabled, false);
  button("站点账号导入").onClick();
  assert.equal(find((node) => node.props?.["aria-label"] === "导入到的站点").value, "b");
  button("批量粘贴").onClick();
  assert.equal(button("批量验证并导入").disabled, true);
  button("取消").onClick();
  button("导入密钥").onClick();
  assert.equal(field("API 密钥").value, "");
  button("新建密钥").onClick({});
  fill("令牌名称（可选）", "name");
  fill("分组名称（可选）", "group");
  await button("创建并发布分组").onClick();
  assert.deepEqual(calls, [{ siteId: "b", name: "name", providerName: "group", group: "pro" }]);
});
