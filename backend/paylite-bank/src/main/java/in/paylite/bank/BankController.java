package in.paylite.bank;

import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/bank")
public class BankController {

    private final BankService bankService;

    public BankController(BankService bankService) {
        this.bankService = bankService;
    }

    @PostMapping("/debits")
    public BankService.DebitResponse debit(@RequestBody BankService.DebitRequest request) {
        return bankService.debit(request);
    }

    @GetMapping("/debits/{reference}")
    public BankService.StatusResponse status(@PathVariable String reference) {
        return bankService.checkStatus(reference);
    }
}
