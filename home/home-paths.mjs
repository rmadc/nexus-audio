import {resolve,sep} from 'node:path';
import {pathToFileURL} from 'node:url';

// Everything HOME writes lives in one data folder. HOME_DATA_DIR moves it, for
// example to a container volume. Without it, the folder of server.mjs is used.
export function dataPaths(codeRoot,dataDir){
  const base=dataDir?pathToFileURL(resolve(dataDir)+sep):codeRoot;
  return {
    stateDir:new URL('./.home-state/',base),
    configFile:new URL('./home-config.json',base),
    configTmpFile:new URL('./home-config.json.tmp',base),
  };
}
