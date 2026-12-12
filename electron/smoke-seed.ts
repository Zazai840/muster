// Seeds the smoke run's disposable home with one finished Answer whose page tries to leave its frame, so the launch check can look at a real Output frame.
import { Store, musterHome } from "../src/db.ts";
import { join } from "node:path";

const store = new Store(join(musterHome(), "muster.db"));
store.addProject({ name: "smoke", repo: process.cwd(), aliases: [], spaces: 1 });
const run = store.createRoutedRun("fake", 1, "", [{ goal: "show the smoke page", kind: "answer", level: "default", project: "smoke", base: null, route: { how: "assigned", why: "launch check" } }]);
const [task] = store.tasks(run);
store.update(task.id, { status: "done", finished_at: Date.now(), result: "The smoke page.", output: `<h1>Smoke output</h1><svg viewBox="0 0 9 9" role="img" aria-label="A square"><rect width="9" height="9"/></svg><a href="http://127.0.0.1:9/leave">leave</a><script>document.title="RAN"</script>` });
store.close();
