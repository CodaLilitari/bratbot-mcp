// Some hosts pass on only content and others only structuredContent. State that
// matters, such as who started the view, has to be readable in both.
export const facts=value=>({type:'text',text:JSON.stringify(value)});

export function cameraReply({frame,...metadata}){
  if(!frame)return {isError:true,content:[{type:'text',text:metadata.detail},facts(metadata)],structuredContent:metadata};
  const {width,height,mimeType,data}=frame;
  const {detail,...view}=metadata;
  const seen={...view,width,height};
  return {content:[{type:'image',mimeType,data},facts(seen)],structuredContent:seen};
}
