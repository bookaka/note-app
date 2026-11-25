/** Start a note from a template (built in or your own). */
import { errorKey } from "../../mobile/src/errors";
import { translate } from "../../mobile/src/i18n";
import { useStore, useStoreQuery, useT } from "../../mobile/src/store/provider";
import {
  BUILTIN_TEMPLATES,
  builtinTemplateState,
  freshBody,
  type BuiltinTemplate,
} from "../../mobile/src/templates";
import type { MessageKey } from "../../mobile/src/i18n";
import { go, Icon, Sheet } from "./ui";
import { showToast } from "./toast";
import { ask } from "./confirm";

const NAME: Record<BuiltinTemplate, MessageKey> = {
  meeting: "templateMeeting",
  weekly: "templateWeekly",
  trip: "templateTrip",
};

export function TemplateSheet({
  folderId,
  onClose,
}: {
  folderId: string | null;
  onClose: () => void;
}) {
  const { t, lang } = useT();
  const store = useStore();
  const mine = useStoreQuery((s) => s.listTemplates());
  const create = (title: string, state: Uint8Array | undefined) => {
    if (!state) return;
    try {
      const note = store.createNote({ title, folderId });
      const body = freshBody(state);
      store.appendBody(note.id, body.update, body.text);
      onClose();
      go(`#/note/${note.id}`);
    } catch (e) {
      showToast(translate(lang, errorKey(e)));
    }
  };
  return (
    <Sheet title={t("fromTemplate")} onClose={onClose}>
      <div className="menu">
        <div className="label">{t("builtinTemplates")}</div>
        {BUILTIN_TEMPLATES.map((k) => (
          <button
            key={k}
            className="menu-row"
            onClick={() => create(t(NAME[k]), builtinTemplateState(k, lang))}
          >
            <Icon name="note" size={18} /> {t(NAME[k])}
          </button>
        ))}
        <div className="label">{t("myTemplates")}</div>
        {mine.length === 0 && (
          <div className="sub" style={{ padding: "4px 10px" }}>
            {t("noTemplates")}
          </div>
        )}
        {mine.map((tpl) => (
          <div className="step" key={tpl.id}>
            <button
              className="menu-row grow"
              onClick={() => create(tpl.name, store.templateBody(tpl.id))}
            >
              <Icon name="note" size={18} /> {tpl.name}
            </button>
            <button
              className="icon-btn"
              aria-label={t("delete")}
              onClick={async () => {
                if (await ask(t("deleteTemplateConfirm", { name: tpl.name })))
                  store.deleteTemplate(tpl.id);
              }}
            >
              <Icon name="trash" size={16} />
            </button>
          </div>
        ))}
      </div>
    </Sheet>
  );
}
