import React from 'react';

interface FileTypeIconProps {
  filePath: string;
}

type FileIconKind =
  | 'markdown'
  | 'typescript'
  | 'react'
  | 'javascript'
  | 'json'
  | 'css'
  | 'html'
  | 'go'
  | 'python'
  | 'rust'
  | 'idl'
  | 'shell'
  | 'sql'
  | 'config'
  | 'code'
  | 'image'
  | 'git'
  | 'docker'
  | 'lock'
  | 'default';

interface FileIconMeta {
  kind: FileIconKind;
  color: string;
}

function getBasename(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return (idx >= 0 ? filePath.slice(idx + 1) : filePath).toLowerCase();
}

function getExtension(base: string): string {
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
}

function resolveFileIconMeta(filePath: string): FileIconMeta {
  const base = getBasename(filePath);

  if (base === 'package-lock.json' || base === 'yarn.lock' || base === 'pnpm-lock.yaml') {
    return { kind: 'lock', color: '#71717a' };
  }
  if (base === 'dockerfile' || base.startsWith('dockerfile.') || base.startsWith('docker-compose')) {
    return { kind: 'docker', color: '#0284c7' };
  }
  if (base === '.gitignore' || base === '.gitattributes' || base === '.gitmodules') {
    return { kind: 'git', color: '#f97316' };
  }
  if (base === '.env' || base.startsWith('.env.')) {
    return { kind: 'config', color: '#64748b' };
  }

  const ext = getExtension(base);
  switch (ext) {
    case '.md':
    case '.mdx':
      return { kind: 'markdown', color: '#519aba' };
    case '.ts':
    case '.mts':
    case '.cts':
      return { kind: 'typescript', color: '#3178c6' };
    case '.tsx':
    case '.jsx':
      return { kind: 'react', color: '#0891b2' };
    case '.js':
    case '.mjs':
    case '.cjs':
      return { kind: 'javascript', color: '#ca8a04' };
    case '.json':
    case '.jsonc':
    case '.json5':
      return { kind: 'json', color: '#ca8a04' };
    case '.css':
    case '.scss':
    case '.sass':
    case '.less':
      return { kind: 'css', color: '#2563eb' };
    case '.html':
    case '.htm':
    case '.xml':
      return { kind: 'html', color: '#ea580c' };
    case '.go':
      return { kind: 'go', color: '#0891b2' };
    case '.py':
    case '.pyi':
      return { kind: 'python', color: '#3b82f6' };
    case '.rs':
      return { kind: 'rust', color: '#ea580c' };
    case '.proto':
    case '.thrift':
    case '.idl':
    case '.graphql':
    case '.gql':
      return { kind: 'idl', color: '#8b5cf6' };
    case '.sh':
    case '.bash':
    case '.zsh':
    case '.fish':
      return { kind: 'shell', color: '#10b981' };
    case '.sql':
      return { kind: 'sql', color: '#0ea5e9' };
    case '.yml':
    case '.yaml':
    case '.toml':
    case '.ini':
    case '.conf':
      return { kind: 'config', color: '#64748b' };
    case '.java':
    case '.swift':
      return { kind: 'code', color: '#f97316' };
    case '.kt':
    case '.php':
      return { kind: 'code', color: '#7c3aed' };
    case '.rb':
      return { kind: 'code', color: '#e11d48' };
    case '.c':
    case '.cc':
    case '.cpp':
    case '.h':
    case '.hpp':
    case '.cs':
      return { kind: 'code', color: '#2563eb' };
    case '.png':
    case '.jpg':
    case '.jpeg':
    case '.gif':
    case '.svg':
    case '.webp':
    case '.ico':
      return { kind: 'image', color: '#a855f7' };
    case '.lock':
      return { kind: 'lock', color: '#71717a' };
    default:
      return { kind: 'default', color: 'var(--text-tertiary)' };
  }
}

function renderIconSvg(meta: FileIconMeta): React.ReactNode {
  const { kind, color } = meta;

  switch (kind) {
    case 'markdown':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="1.5" y="3" width="13" height="10" rx="1.6" stroke={color} strokeWidth="1.3" />
          <path
            d="M3.75 10.25V5.75L5.5 7.9L7.25 5.75V10.25"
            stroke={color}
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M11 5.75V10.1M9.4 8.5L11 10.25L12.6 8.5"
            stroke={color}
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'typescript':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="1.75" y="1.75" width="12.5" height="12.5" rx="2.2" fill={color} fillOpacity="0.14" stroke={color} strokeWidth="1.2" />
          <path
            d="M4 6.2H7.6M5.8 6.2V11.2M11.9 6.7C11.4 6.2 10.5 6.05 9.95 6.4C9.35 6.78 9.45 7.55 10.1 7.9L11.2 8.45C11.95 8.85 12.1 9.65 11.45 10.25C10.85 10.8 9.75 10.8 9.1 10.2"
            stroke={color}
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'javascript':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="1.75" y="1.75" width="12.5" height="12.5" rx="2.2" fill={color} fillOpacity="0.14" stroke={color} strokeWidth="1.2" />
          <path
            d="M6.4 6.1V9.9C6.4 10.75 5.8 11.25 5 11.25C4.55 11.25 4.2 11.1 3.95 10.85M11.8 6.7C11.35 6.2 10.45 6.05 9.9 6.4C9.3 6.78 9.4 7.55 10.05 7.9L11.15 8.45C11.9 8.85 12.05 9.65 11.4 10.25C10.8 10.8 9.7 10.8 9.05 10.2"
            stroke={color}
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'react':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="1.25" fill={color} />
          <ellipse cx="8" cy="8" rx="6" ry="2.35" stroke={color} strokeWidth="1.15" />
          <ellipse cx="8" cy="8" rx="6" ry="2.35" transform="rotate(60 8 8)" stroke={color} strokeWidth="1.15" />
          <ellipse cx="8" cy="8" rx="6" ry="2.35" transform="rotate(120 8 8)" stroke={color} strokeWidth="1.15" />
        </svg>
      );

    case 'json':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M5.75 3.25C4.8 3.25 4.35 3.85 4.35 4.75V6.3C4.35 7.1 3.8 7.65 3 7.95V8.05C3.8 8.35 4.35 8.9 4.35 9.7V11.25C4.35 12.15 4.8 12.75 5.75 12.75M10.25 3.25C11.2 3.25 11.65 3.85 11.65 4.75V6.3C11.65 7.1 12.2 7.65 13 7.95V8.05C12.2 8.35 11.65 8.9 11.65 9.7V11.25C11.65 12.15 11.2 12.75 10.25 12.75"
            stroke={color}
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'css':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M6.25 3.25L4.85 12.75M11.15 3.25L9.75 12.75M3.25 6.25H13.15M2.85 10H12.75"
            stroke={color}
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'html':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M5.25 4.75L2.25 8L5.25 11.25M10.75 4.75L13.75 8L10.75 11.25M8.9 3.75L7.1 12.25"
            stroke={color}
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'go':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M7.15 5.45C6.5 4.95 5.5 4.85 4.65 5.25C3.65 5.75 3.15 6.9 3.25 8.15C3.35 9.55 4.35 10.7 5.7 10.7C6.8 10.7 7.5 10.05 7.6 8.95H5.85M11.1 5.05C9.65 5.05 8.75 6.25 8.75 7.9C8.75 9.55 9.65 10.7 11.1 10.7C12.55 10.7 13.45 9.55 13.45 7.9C13.45 6.25 12.55 5.05 11.1 5.05Z"
            stroke={color}
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'python':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M7.95 2.5C5.9 2.5 5.75 3.35 5.75 4.25V5.5H8.5V6.1H4.55C3.4 6.1 2.75 6.85 2.75 8.05C2.75 9.25 3.35 9.95 4.55 9.95H5.4V8.8C5.4 7.75 6.1 7.1 7.2 7.1H9.7C10.55 7.1 11.1 6.55 11.1 5.75V4.25C11.1 3.25 10.1 2.5 7.95 2.5ZM8.05 13.5C10.1 13.5 10.25 12.65 10.25 11.75V10.5H7.5V9.9H11.45C12.6 9.9 13.25 9.15 13.25 7.95C13.25 6.75 12.65 6.05 11.45 6.05H10.6V7.2C10.6 8.25 9.9 8.9 8.8 8.9H6.3C5.45 8.9 4.9 9.45 4.9 10.25V11.75C4.9 12.75 5.9 13.5 8.05 13.5Z"
            stroke={color}
            strokeWidth="1.15"
            strokeLinejoin="round"
          />
          <circle cx="6.95" cy="4.05" r="0.65" fill={color} />
          <circle cx="9.05" cy="11.95" r="0.65" fill={color} />
        </svg>
      );

    case 'rust':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="2.75" stroke={color} strokeWidth="1.3" />
          <path
            d="M8 2.25V3.75M8 12.25V13.75M2.25 8H3.75M12.25 8H13.75M3.95 3.95L5 5M11 11L12.05 12.05M12.05 3.95L11 5M5 11L3.95 12.05"
            stroke={color}
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'idl':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M8 2.75L12.75 5.5V10.5L8 13.25L3.25 10.5V5.5L8 2.75Z"
            stroke={color}
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <circle cx="8" cy="2.75" r="1.1" fill={color} />
          <circle cx="3.25" cy="10.5" r="1.1" fill={color} />
          <circle cx="12.75" cy="10.5" r="1.1" fill={color} />
        </svg>
      );

    case 'shell':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2" y="2.75" width="12" height="10.5" rx="1.8" stroke={color} strokeWidth="1.25" />
          <path
            d="M4.5 6.1L6.75 8L4.5 9.9M7.75 10.25H11"
            stroke={color}
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'sql':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <ellipse cx="8" cy="4.25" rx="4.75" ry="1.75" stroke={color} strokeWidth="1.25" />
          <path
            d="M3.25 4.25V11.75C3.25 12.72 5.38 13.5 8 13.5C10.62 13.5 12.75 12.72 12.75 11.75V4.25M3.25 8C3.25 8.97 5.38 9.75 8 9.75C10.62 9.75 12.75 8.97 12.75 8"
            stroke={color}
            strokeWidth="1.25"
          />
        </svg>
      );

    case 'config':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M2.75 4.75H7.25M10.25 4.75H13.25M2.75 8H4.75M7.75 8H13.25M2.75 11.25H9.25M12.25 11.25H13.25"
            stroke={color}
            strokeWidth="1.3"
            strokeLinecap="round"
          />
          <circle cx="8.75" cy="4.75" r="1.25" stroke={color} strokeWidth="1.2" />
          <circle cx="6.25" cy="8" r="1.25" stroke={color} strokeWidth="1.2" />
          <circle cx="10.75" cy="11.25" r="1.25" stroke={color} strokeWidth="1.2" />
        </svg>
      );

    case 'code':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M4.25 2.25H9.75L12.75 5.25V13.25C12.75 13.66 12.41 14 12 14H4.25C3.84 14 3.5 13.66 3.5 13.25V3C3.5 2.59 3.84 2.25 4.25 2.25Z"
            stroke={color}
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path
            d="M6.75 8L5.35 9.4L6.75 10.8M9.5 8L10.9 9.4L9.5 10.8"
            stroke={color}
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'image':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.6" stroke={color} strokeWidth="1.25" />
          <circle cx="5.75" cy="6" r="1" fill={color} />
          <path
            d="M3.25 11.75L6.5 8.5L8.75 10.6L10.6 8.95L12.75 11.75"
            stroke={color}
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'git':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="5" cy="3.75" r="1.4" stroke={color} strokeWidth="1.25" />
          <circle cx="5" cy="12.25" r="1.4" stroke={color} strokeWidth="1.25" />
          <circle cx="11.25" cy="6" r="1.4" stroke={color} strokeWidth="1.25" />
          <path
            d="M5 5.15V10.85M11.25 7.4C11.25 9.4 9.5 10.25 5 10.25"
            stroke={color}
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'docker':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M8 2.3L13.1 5.15V10.85L8 13.7L2.9 10.85V5.15L8 2.3Z"
            stroke={color}
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M2.9 5.15L8 8L13.1 5.15M8 8V13.7"
            stroke={color}
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'lock':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="3.5" y="7.25" width="9" height="6.25" rx="1.4" stroke={color} strokeWidth="1.25" />
          <path
            d="M5.5 7.25V5.35C5.5 3.97 6.62 2.85 8 2.85C9.38 2.85 10.5 3.97 10.5 5.35V7.25"
            stroke={color}
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'default':
    default:
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M4.25 2.25H9.5L12.75 5.5V13C12.75 13.41 12.41 13.75 12 13.75H4.25C3.84 13.75 3.5 13.41 3.5 13V3C3.5 2.59 3.84 2.25 4.25 2.25Z"
            stroke={color}
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path d="M9.5 2.25V5.5H12.75" stroke={color} strokeWidth="1.2" strokeLinejoin="round" />
        </svg>
      );
  }
}

export const FileTypeIcon: React.FC<FileTypeIconProps> = ({ filePath }) => {
  const meta = resolveFileIconMeta(filePath);
  return <span className="file-type-icon">{renderIconSvg(meta)}</span>;
};
