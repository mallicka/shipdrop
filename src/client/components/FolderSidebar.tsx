import { useState, type ReactNode } from 'react';
import { useDroppable } from '@dnd-kit/core';
import type { Folder } from '../db';

interface FolderSidebarProps {
  folders: Folder[];
  totalSites: number;
  unfiledCount: number;
  folderCounts: Record<string, number>;
  activeFolder: string;
  onSelect: (folderId: string) => void;
  onCreate: (name: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
}

function FolderDropItem({
  id,
  label,
  dotColor,
  count,
  active,
  onClick,
  children,
}: {
  id: string;
  label: string;
  dotColor?: string;
  count: number;
  active: boolean;
  onClick: () => void;
  children?: ReactNode;
}) {
  const { isOver, setNodeRef } = useDroppable({ id });
  return (
    <div
      ref={setNodeRef}
      className={`folder-item${active ? ' active' : ''}${isOver ? ' over' : ''}`}
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onClick();
      }}
      aria-pressed={active}
    >
      {dotColor && <span className="folder-dot" style={{ background: dotColor }} />}
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
      <span className="folder-count">{count}</span>
      {children}
    </div>
  );
}

const FOLDER_COLORS = ['#22d3ee', '#fbbf24', '#a78bfa', '#34d399', '#fb7185', '#60a5fa'];

export function FolderSidebar({
  folders,
  totalSites,
  unfiledCount,
  folderCounts,
  activeFolder,
  onSelect,
  onCreate,
  onRename,
  onDelete,
}: FolderSidebarProps) {
  const [newName, setNewName] = useState('');
  const sorted = [...folders].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

  function createFolder() {
    const name = newName.trim();
    if (!name) return;
    onCreate(name);
    setNewName('');
  }

  return (
    <aside className="sidebar">
      <section className="card">
        <div className="card-head">
          <div>
            <h2>Folders</h2>
            <p className="hint">Drag a site card onto a folder to organize it.</p>
          </div>
        </div>

        <div className="folder-list">
          <FolderDropItem
            id="folder:all"
            label="All Sites"
            count={totalSites}
            active={activeFolder === 'all'}
            onClick={() => onSelect('all')}
          />
          <FolderDropItem
            id="folder:unfiled"
            label="Unfiled"
            count={unfiledCount}
            active={activeFolder === 'unfiled'}
            onClick={() => onSelect('unfiled')}
          />
          <div className="divider" style={{ margin: '6px 0' }} />
          {sorted.map((folder) => (
            <FolderDropItem
              key={folder.id}
              id={`folder:${folder.id}`}
              label={folder.name}
              dotColor={folder.color}
              count={folderCounts[folder.id] ?? 0}
              active={activeFolder === folder.id}
              onClick={() => onSelect(folder.id)}
            >
              <span className="folder-actions">
                <button
                  className="tiny-icon"
                  type="button"
                  title="Rename folder"
                  onClick={(e) => {
                    e.stopPropagation();
                    const next = window.prompt('Rename folder', folder.name);
                    if (next && next.trim()) onRename(folder.id, next.trim());
                  }}
                >
                  ✎
                </button>
                <button
                  className="tiny-icon"
                  type="button"
                  title="Delete folder"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (window.confirm(`Delete folder "${folder.name}"? Sites stay deployed and become unfiled.`)) {
                      onDelete(folder.id);
                    }
                  }}
                >
                  ✕
                </button>
              </span>
            </FolderDropItem>
          ))}
          {sorted.length === 0 && <div className="muted">No folders yet.</div>}
        </div>

        <div className="divider" />
        <div className="field">
          <label htmlFor="newFolderName">New folder</label>
          <div className="row">
            <input
              id="newFolderName"
              type="text"
              placeholder="e.g. Client Work"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') createFolder();
              }}
            />
            <button className="btn small" type="button" onClick={createFolder}>
              Add
            </button>
          </div>
        </div>
        <p className="muted mt-sm">
          Folder colors rotate automatically ({FOLDER_COLORS.length} palette colors).
        </p>
      </section>
    </aside>
  );
}
