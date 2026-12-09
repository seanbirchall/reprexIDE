/**
 * Chat Main Layout (reprex.org)
 * 
 * Composes ChatMessages and ChatInput into a single layout
 * for the chat view's left panel.
 */

import { w2layout } from "/lib/js/w2ui.js";
import { ChatMessages } from "/js/chat_main_messages.js";
import { ChatInput, focusInput } from "/js/chat_main_input.js";

// =============================================================================
// LAYOUT
// =============================================================================

export const ChatMain = new w2layout({
  name: "chatMain",
  padding: 0,
  panels: [
    { 
      type: "main", 
      style: "background-color: white; border-right: 1px solid #e5e7eb;", 
      overflow: "hidden" 
    },
    { 
      type: "bottom", 
      size: 175, 
      resizable: true, 
      style: "background-color: white; border-top: 1px solid #e5e7eb;", 
      overflow: "hidden" 
    },
  ],
  onRender(event) {
    event.done(() => {
      ChatMain.html("main", ChatMessages);
      ChatMain.html("bottom", ChatInput);
    });
  },
});

// =============================================================================
// PUBLIC API
// =============================================================================

export { focusInput };

// Re-export from chat_main_messages for convenience
export {
  addMessage,
  clearMessages,
  createStreamingMessage,
  updateStreamingMessage,
  finalizeStreamingMessage,
  addToolCall,
  finalizeToolCall,
} from "/js/chat_main_messages.js";

// Re-export from chat_input for convenience
export { clearInput } from "/js/chat_main_input.js";