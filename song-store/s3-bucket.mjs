// One S3 bucket, on Garage or on AWS, as the archive uses it.
import fs from 'node:fs';
import {S3Client,ListObjectsV2Command,PutObjectCommand,GetObjectCommand,DeleteObjectCommand} from '@aws-sdk/client-s3';
import {NodeHttpHandler} from '@smithy/node-http-handler';

// A sleeping PC does not answer at all, so connecting must give up quickly:
// a song is waiting while the store asks.
const CONNECT_MS=2000,IDLE_MS=30000;

export function createBucket({endpoint,region,bucket,accessKeyId,secretAccessKey}){
 const client=new S3Client({
  region,
  // Without an endpoint this is AWS itself.
  ...(endpoint?{endpoint,forcePathStyle:true}:{}),
  ...(accessKeyId?{credentials:{accessKeyId,secretAccessKey}}:{}),
  requestChecksumCalculation:'WHEN_REQUIRED',responseChecksumValidation:'WHEN_REQUIRED',
  maxAttempts:2,
  requestHandler:new NodeHttpHandler({connectionTimeout:CONNECT_MS,socketTimeout:IDLE_MS})
 });
 const send=command=>client.send(command);
 return {
  async list(){
   const objects=[];let token;
   do{
    const page=await send(new ListObjectsV2Command({Bucket:bucket,ContinuationToken:token}));
    for(const o of page.Contents||[])objects.push({key:o.Key,size:o.Size});
    token=page.IsTruncated?page.NextContinuationToken:undefined;
   }while(token);
   return objects;
  },
  async put(key,file){
   const body=fs.createReadStream(file);
   try{await send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,ContentLength:fs.statSync(file).size}));}
   finally{body.destroy();}
  },
  // A readable stream, or null when the bucket has no such object.
  async get(key){
   try{return (await send(new GetObjectCommand({Bucket:bucket,Key:key}))).Body;}
   catch(e){if(e.name==='NoSuchKey')return null;throw e;}
  },
  async remove(key){await send(new DeleteObjectCommand({Bucket:bucket,Key:key}));}
 };
}

// S3ARCHIVE_NAMES lists the archives, for example "intel,thinkpad". Each has its
// own S3ARCHIVE_<NAME>_ENDPOINT, _BUCKET, _REGION and _LIMIT_GB, and may have its
// own keys. Otherwise the standard AWS variables apply.
export function s3ArchiveTargets(env=process.env){
 return (env.S3ARCHIVE_NAMES||'').split(',').map(x=>x.trim()).filter(Boolean).map(name=>{
  const get=key=>env[`S3ARCHIVE_${name.toUpperCase()}_${key}`];
  const bucket=get('BUCKET'),limit=Number(get('LIMIT_GB'))*1024**3;
  if(!bucket||!(limit>0))throw Error(`S3 archive ${name} needs BUCKET and LIMIT_GB`);
  return {name,limit,bucket:createBucket({bucket,
   endpoint:get('ENDPOINT'),region:get('REGION')||env.AWS_REGION||'garage',
   accessKeyId:get('ACCESS_KEY_ID')||env.AWS_ACCESS_KEY_ID,
   secretAccessKey:get('SECRET_ACCESS_KEY')||env.AWS_SECRET_ACCESS_KEY})};
 });
}
