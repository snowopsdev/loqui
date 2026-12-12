import { useTranslation } from "react-i18next";
import { Download, Trash2, Upload } from "./icons";
import { Toggle } from "./ui/toggle";

/**
 * The dictionary's whole-list controls, as Margin action rows in the detail
 * pane: auto-learn with its explanation, then import, export and clear. Each
 * action keeps a visible word; icons only lead it.
 */
export function DictionaryHeaderActions(props: {
  onClearAll: () => void;
  onExport: () => void;
  onImport: () => void;
  autoLearn: boolean;
  onAutoLearnChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="margin-tool-actions">
      <label className="margin-tool-action cursor-pointer [&>button]:border [&>button]:border-muted-foreground [&>button]:bg-surface-3! [&>button:hover]:bg-surface-3! [&>button:focus-visible]:ring-2! [&>button:focus-visible]:ring-ring! [&>button>span]:bg-muted-foreground! [&>button[aria-checked=true]]:bg-foreground! [&>button[aria-checked=true]:hover]:bg-foreground! [&>button[aria-checked=true]>span]:bg-background! [&>button]:duration-(--motion-fast)! [&>button>span]:duration-(--motion-fast)!">
        <span className="margin-tool-action-body" aria-hidden="true">
          {t("settingsPage.dictionary.autoLearnTitle")}
          <small>{t("settingsPage.dictionary.autoLearnDescription")}</small>
        </span>
        <Toggle
          checked={props.autoLearn}
          onChange={props.onAutoLearnChange}
          aria-label={t("settingsPage.dictionary.autoLearnTitle")}
        />
      </label>
      <button type="button" onClick={props.onImport} className="margin-tool-action">
        <Upload size={14} aria-hidden="true" />
        <span>{t("dictionary.import")}</span>
      </button>
      <button type="button" onClick={props.onExport} className="margin-tool-action">
        <Download size={14} aria-hidden="true" />
        <span>{t("dictionary.exportAction")}</span>
      </button>
      <button
        type="button"
        onClick={props.onClearAll}
        data-destructive="true"
        className="margin-tool-action"
      >
        <Trash2 size={14} aria-hidden="true" />
        <span>{t("dictionary.clearAll")}</span>
      </button>
    </div>
  );
}
