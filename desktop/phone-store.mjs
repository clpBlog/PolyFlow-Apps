import { createReaderStore } from "../server/mail-reader-state.mjs";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { serializeWrite, writePrivateJson } from "../server/private-json.mjs";
import { snapshot as schedule } from "../server/personal-schedule.mjs";
import { snapshot as tasks } from "../server/personal-tasks.mjs";
import { updateList as setSchedule } from "../web/src/scheduleModel.js";
import { updateList as setTask } from "../web/src/tasksModel.js";

async function getJson(file) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}
export function phoneStore(root, changed) {
  const dir = join(root, "private");
  const identity = join(dir, "phone-identity.json");
  async function device() {
    return serializeWrite(identity, async () => {
      const saved = await getJson(identity);
      if (saved) return saved;
      const id = randomUUID();
      await writePrivateJson(identity, id);
      return id;
    });
  }
  async function verify(owner, expected) {
    const scope = (await getJson(join(dir, "browser-canvas.json")))?.sourceAccountKey || "";
    if (expected && scope !== expected) throw Error("ACCOUNT");
    if (scope && owner && createHash("sha256").update("https://canvas.polyu.edu.hk/" + owner).digest("hex") !== scope) throw Error("ACCOUNT");
    return scope;
  }
  async function plan({kind, revision, changes}, allowed) {
    if (!["schedule","tasks"].includes(kind)) throw Error("BAD_REQUEST");
    const [read, update, key] = kind === "schedule" ? [schedule, setSchedule, "items"] : [tasks, setTask, "tasks"];
    const file = join(dir, "personal-" + kind + ".json");
    return serializeWrite(file, async () => {
      const data = await read(file);
      const fields = ["id","title","date","course","note","done","createdAt",
        ...(kind === "tasks" ? ["priority"] : ["start","end"])];
      const project = () => ({revision:data.revision,[key]:data[key].map(item =>
        Object.fromEntries(fields.map(field=>[field,item[field]])))});
      if (!changes) return revision === data.revision ? null : project();
      if (revision !== data.revision) throw Error("CONFLICT");
      if (!Array.isArray(changes) || changes.length > 100) throw Error("BAD_REQUEST");
      const list = data[key];
      for (const {id,item} of changes) {
        if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)) throw Error("BAD_REQUEST");
        if (item === null) update(list,id,"DELETE",null);
        else {
          if (id !== item?.id || typeof item.done !== "boolean") throw Error("BAD_REQUEST");
          const {id:unused, createdAt, done, ...fields} = item;
          if (list.some(row => row.id === id)) update(list,id,"PATCH",{...fields,done});
          else {
            if (list.length >= 5000) throw Error("LIMIT");
            update(list,id,"POST",fields);
            if (done) update(list,id,"PATCH",{done});
          }
        }
      }
      if (!allowed()) throw Error("LINK_CLOSED");
      data.revision++;
      await writePrivateJson(file, data);
      changed?.();
      return project();
    });
  }
  async function mail() {
    const cached = await getJson(join(dir, "browser-outlook.json"));
    return { outlook: cached?.data || { mails: [] }, reader: await createReaderStore(dir).get() };
  }
  return { device, verify, plan, mail };
}
