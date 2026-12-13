import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function emptyState(){return {notes:[],events:[],cards:[],reviews:[],attachments:[],settings:{theme:'warm'},initialized:true};}
export function createStore(directory){
  fs.mkdirSync(directory,{recursive:true});
  const uploadDir=path.join(directory,'uploads');fs.mkdirSync(uploadDir,{recursive:true});
  const db=new DatabaseSync(path.join(directory,'daily-review.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)');
  let firstRun=!db.prepare('SELECT value FROM app_state WHERE id=1').get();
  const read=db.prepare('SELECT value FROM app_state WHERE id=1');
  const write=db.prepare('INSERT INTO app_state(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value');
  if(firstRun)write.run(JSON.stringify(emptyState()));
  return {
    firstRun, directory, uploadDir,
    load(){return JSON.parse(read.get().value);},
    save(state){db.exec('BEGIN IMMEDIATE');try{write.run(JSON.stringify(state));db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}},
    writeImage(id,bytes){fs.writeFileSync(path.join(uploadDir,id),bytes,{flag:'wx'});},
    readImage(id){if(!/^[a-zA-Z0-9_-]+$/.test(id))throw Error('Invalid image id');return fs.readFileSync(path.join(uploadDir,id));},
    close(){db.close();}
  };
}
