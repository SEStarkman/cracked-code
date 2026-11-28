import { useEffect, useRef } from "react";
import { DiffEditor } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import type { Proposal } from "./api";
export default function ReviewEditor({
  review,
  language,
}: {
  review: Proposal;
  language: string;
}) {
  const models = useRef<editor.IDiffEditorModel | null>(null);
  useEffect(
    () => () => {
      const old = models.current;
      setTimeout(() => {
        if (old && !old.original.isDisposed()) old.original.dispose();
        if (old && !old.modified.isDisposed()) old.modified.dispose();
      }, 0);
    },
    [],
  );
  return (
    <DiffEditor
      original={review.before || ""}
      modified={review.after}
      originalModelPath={"file:///reviews/" + review.id + "/original"}
      modifiedModelPath={"file:///reviews/" + review.id + "/modified"}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      language={language}
      theme="crackedcode"
      onMount={(ed) => {
        models.current = ed.getModel();
      }}
      options={{
        readOnly: true,
        renderSideBySide: false,
        fontSize: 12,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        automaticLayout: true,
      }}
    />
  );
}
