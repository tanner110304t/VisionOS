import { useContext } from 'react';
import { AppContext, type AppContextValue } from '@renderer/app/AppStateProvider';

export function useAppContext(): AppContextValue {
  const value = useContext(AppContext);
  if (value === null) {
    throw new Error('useAppContext must be used inside AppStateProvider.');
  }
  return value;
}
