import {Rpc} from '@opencode/plugin/rpc';

export const ID = 'suggested-reply';

export const SuggestedReply = Rpc.define({
  id: ID,
  methods: {
    get: {
      input: {
        type: 'object', properties: {sessionID: {type: 'string'}}, required: ['sessionID'], additionalProperties: false
      },
      output: {type: 'object', properties: {text: {type: 'string'}}, additionalProperties: false}
    }
  },
  events: {}
});
