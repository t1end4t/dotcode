import type { DragEvent } from 'react';

const mime = 'application/x-dotcode-workspace-reference';
export const attachmentKinds = { service: 'Service', model: 'Local model', 'model-repo': 'Hugging Face', 'model-file': 'Remote file', unmanaged: 'Unmanaged' } as const;
export type WorkspaceAttachment = { kind: keyof typeof attachmentKinds; id: string; label: string };
export const attachmentKey = ({ kind, id }: Pick<WorkspaceAttachment, 'kind' | 'id'>) => `${kind}:${id}`;
export const workspaceAttachmentLimit = 8;

export function attachmentDrag(type: string, data: string) {
  return { draggable: true, onDragStart(event: DragEvent) {
    const source = event.currentTarget;
    const { left, top } = source.getBoundingClientRect();
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData(type, data);
    event.dataTransfer.setDragImage(source, event.clientX - left, event.clientY - top);
  } };
}

export function workspaceDrag(item: WorkspaceAttachment) {
  return attachmentDrag(mime, JSON.stringify(item));
}

export function workspaceDrop(onAttach: (item: WorkspaceAttachment) => void, fallback: { onDragOver: (event: DragEvent) => void; onDrop: (event: DragEvent) => void }) {
  return {
    onDragOver(event: DragEvent) {
      if (!event.dataTransfer.types.includes(mime)) return fallback.onDragOver(event);
      event.preventDefault(); event.dataTransfer.dropEffect = 'copy';
    },
    onDrop(event: DragEvent) {
      if (!event.dataTransfer.types.includes(mime)) return fallback.onDrop(event);
      event.preventDefault(); event.stopPropagation();
      const data = event.dataTransfer.getData(mime);
      if (data.length > 16384) return;
      let item;
      try { item = JSON.parse(data); } catch { return; }
      if (item && typeof item.kind === 'string' && Object.hasOwn(attachmentKinds, item.kind) &&
        typeof item.id === 'string' && item.id.trim() && item.id.length <= 8192 &&
        typeof item.label === 'string' && item.label.trim() && item.label.length <= 512) {
        onAttach({ kind: item.kind, id: item.id, label: item.label });
      }
    },
  };
}
