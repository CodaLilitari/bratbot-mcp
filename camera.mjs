export function cameraReply({frame,...metadata}){
  if(!frame)return {isError:true,content:[{type:'text',text:metadata.detail}],structuredContent:metadata};
  const {width,height,mimeType,data}=frame;
  const {detail,...view}=metadata;
  return {content:[{type:'image',mimeType,data}],structuredContent:{...view,width,height}};
}
