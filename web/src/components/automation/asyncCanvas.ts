import { defineAsyncComponent, h } from "vue";
import StateNote from "./StateNote.vue";

/**
 * The canvas, loaded when a workflow is first shown because Vue Flow is large. It fails to load offline, or when a
 * deploy replaced the file under an open tab; only a reload helps the second, and leaving still warns about unsaved edits.
 */
export default defineAsyncComponent({
  loader: () => import("./WorkflowCanvas.vue"),
  errorComponent: () => h(StateNote, { text: "Couldn’t load the canvas.", bad: true, class: "flex-1" }, () => h("button", { type: "button", class: "btn btn-secondary", onClick: () => location.reload() }, "Reload")),
});
