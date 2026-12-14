import { presignWithContentLength } from "@/lib/s3";
import S3 from "aws-sdk/clients/s3";
const c = new S3({endpoint:'https://acc.r2.cloudflarestorage.com',accessKeyId:'a',secretAccessKey:'b',region:'auto',signatureVersion:'v4'});
presignWithContentLength(c,"uploadPart",{Bucket:"b",Key:"k/x",UploadId:"u",PartNumber:2},5,60).then(u=>{console.log(decodeURIComponent(u)); return c.getSignedUrlPromise("uploadPart",{Bucket:"b",Key:"k/x",UploadId:"u",PartNumber:2})}).then(u=>console.log("plain after:",decodeURIComponent(u)));
