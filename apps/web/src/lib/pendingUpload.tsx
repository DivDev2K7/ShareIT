import { createContext, useContext, useState, type ReactNode } from 'react';

type PendingUploadContextValue = {
  files: File[];
  setFiles: (files: File[]) => void;
  clearFiles: () => void;
};

const PendingUploadContext = createContext<PendingUploadContextValue | null>(null);

export function PendingUploadProvider({ children }: { children: ReactNode }) {
  const [files, setFiles] = useState<File[]>([]);
  return (
    <PendingUploadContext.Provider
      value={{
        files,
        setFiles,
        clearFiles: () => setFiles([]),
      }}
    >
      {children}
    </PendingUploadContext.Provider>
  );
}

export function usePendingUpload() {
  const ctx = useContext(PendingUploadContext);
  if (!ctx) {
    throw new Error('usePendingUpload must be used within PendingUploadProvider');
  }
  return ctx;
}
