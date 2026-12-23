import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';

/**
 * Why the gateway sent the browser back from a sign-in that did not finish: `/?signin=failed` (Keycloak refused it) or
 * `/?signin=cancelled` (the user did not sign in). The gateway's side is src/Gateway/Auth/SignInFailure.cs.
 */
export type SignInFlag = 'failed' | 'cancelled';

const PARAM = 'signin';

/**
 * Reads the flag once, when the shell first renders, and takes it out of the address by replacing the history entry,
 * so neither a reload nor the Back button shows the notice again. The flag it returns stays until the next full load.
 */
export function useSignInFlag(): SignInFlag | null {
  const [params, setParams] = useSearchParams();
  const [flag] = useState(() => parse(params.get(PARAM)));
  useEffect(() => {
    if (params.has(PARAM)) {
      setParams(
        (current) => {
          current.delete(PARAM);
          return current;
        },
        { replace: true },
      );
    }
  }, [params, setParams]);
  return flag;
}

function parse(value: string | null): SignInFlag | null {
  return value === 'failed' || value === 'cancelled' ? value : null;
}
