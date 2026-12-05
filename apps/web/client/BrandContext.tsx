import {createContext, useContext, useEffect, useId} from 'react';

export interface BrandScope {
  navigate?(path:string):void;
  switchBrand(id: string): void;
  guard(id: string, value: {dirty: boolean; busy: boolean} | null): void;
}
export const BrandContext = createContext<BrandScope>({switchBrand: () => {}, guard: () => {}});
export function useUnsavedBrandChanges(dirty: boolean, busy = false) {
  const scope = useContext(BrandContext), id = useId();
  useEffect(() => {
    scope.guard(id, {dirty, busy});
    return () => scope.guard(id, null);
  }, [scope, id, dirty, busy]);
}
export const useBrandScope = () => useContext(BrandContext);
